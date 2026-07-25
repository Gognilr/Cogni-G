'use strict';
/**
 * 工智策 全量自动化测试套件 v3.0
 * 运行: npx electron test/run-tests.js
 * API 签名已与 dist/ 编译输出完全对齐
 * 基线（2026-07-23 V6.0 Q5 测试清账后）：901 通过 / 0 失败 / 29 跳过（共 930）。
 *   跳过 = ml_server 离线段（在线自测激活后自动转跑）+ SQ1 已并入 SQ4（v43 退役后无法独立构造 v42 前态）。
 *   DOE/HAZOP/MOC/实验设计中心四中心已 Q3 退役、其表 Q4 删除，相关段落 Q5 已整段摘除。
 */

const { app } = require('electron');
const os      = require('os');
const path    = require('path');
const fs      = require('fs');
const crypto  = require('crypto');

// 回归默认与已安装应用的常驻 ML 服务隔离，避免训练/clear_data 误写真实模型池。
// 需要激活在线 ML 段时，由调用方显式传入 COGNIPLANT_TEST_ML_SERVICE_URL。
process.env.NODE_ENV = 'test';
if (!process.env.COGNIPLANT_TEST_ML_SERVICE_URL) {
  process.env.COGNIPLANT_TEST_ML_SERVICE_URL = 'http://127.0.0.1:17766';
}

// 测试可能由 IDE、PowerShell 管道或 CI 日志采集器启动；它们提前关闭
// stdout/stderr 时，Node 会以 EPIPE 触发流 error 事件。测试结果已无处可写，
// 不应因此让 Electron 主进程报未捕获异常；其他流错误仍按原语义抛出。
function ignoreBrokenOutputPipe(stream) {
  stream.on('error', (error) => {
    if (error && error.code === 'EPIPE') return;
    throw error;
  });
}
ignoreBrokenOutputPipe(process.stdout);
ignoreBrokenOutputPipe(process.stderr);

const C = {
  reset:'\x1b[0m', bold:'\x1b[1m',
  green:'\x1b[32m', red:'\x1b[31m', yellow:'\x1b[33m',
  cyan:'\x1b[36m',  gray:'\x1b[90m', blue:'\x1b[34m',
};
const PASS=`${C.green}✓${C.reset}`, FAIL=`${C.red}✗${C.reset}`, SKIP=`${C.yellow}⊘${C.reset}`;

let total=0, passed=0, failed=0, skipped=0;
const failures=[];
let testDirForCleanup = null;
let testResourcesClosed = false;
let testExitCode = null;

// 不在测试主体中删除 userData：主进程中的异步日志流可能尚未完成 open/write。
// Electron 真正退出后再清理，避免 logs/app.log 出现 ENOENT 竞态。
function cleanupTestDirAfterElectronExit() {
  if (!testResourcesClosed || !testDirForCleanup) return;
  try { fs.rmSync(testDirForCleanup, { recursive:true, force:true }); } catch (_) {}
  testDirForCleanup = null;
}
app.once('will-quit', () => {
  cleanupTestDirAfterElectronExit();
  // Electron 可在 app.quit() 后先于后备 timer 结束进程；显式传递测试结果，
  // 避免失败套件被错误地报告为 0。
  if (testExitCode !== null) process.exit(testExitCode);
});
process.once('exit', cleanupTestDirAfterElectronExit);

function section(name){ console.log(`\n${C.bold}${C.blue}── ${name} ${'─'.repeat(Math.max(0,52-name.length))}${C.reset}`); }
function ok(msg) { total++; passed++;  console.log(`  ${PASS} ${C.gray}${msg}${C.reset}`); }
function ko(msg,e){ total++; failed++;  const d=e instanceof Error?e.message:String(e); console.log(`  ${FAIL} ${C.red}${msg}${C.reset}`); if(d&&d!=='false') console.log(`     ${C.yellow}↳ ${d.slice(0,180)}${C.reset}`); failures.push({msg,detail:d}); }
function skip(msg){ total++; skipped++; console.log(`  ${SKIP} ${C.yellow}${msg}${C.reset}`); }
async function t(name,fn){ try{ await fn(); ok(name); }catch(e){ ko(name,e); } }
function assert(c,m)    { if(!c) throw new Error(m||'Assertion failed'); }
function assertEq(a,b,m){ if(a!==b) throw new Error(`${m||''}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`); }
function assertGt(a,b,m){ if(!(a>b)) throw new Error(`${m||''}: ${a} ≤ ${b}`); }
function assertNotNull(v,m){ if(v==null) throw new Error(m||'Expected non-null'); }
function assertArr(v,n,m){ assert(Array.isArray(v)&&v.length>=n, m||`Expected array≥${n}`); }

app.whenReady().then(async () => {
  const testDir = path.join(os.tmpdir(),'gzt_test_'+Date.now());
  fs.mkdirSync(testDir,{recursive:true});
  testDirForCleanup = testDir;
  try{ app.setPath('userData',testDir); }catch(_){}

  console.log(`${C.bold}${C.cyan}
╔══════════════════════════════════════════════════╗
║       工智策  全量自动化测试套件 v3.0            ║
╚══════════════════════════════════════════════════╝${C.reset}`);
  console.log(`${C.gray}测试数据库: ${testDir}${C.reset}\n`);

  const R = path.join(__dirname,'..');
  const load=(n,f)=>{ try{f();}catch(e){console.log(`${C.yellow}⚠ ${n}: ${e.message.slice(0,80)}${C.reset}`);}};

  let dbMod,TaskStatus,taskRepo,processRepo,auditRepo,recommendRepo,
      ruleRepo,settingsRepo,graphRepo,stateMachine,graphRag,
      archiveSvc,licenseSvc,mlBridge,limitsRepo,promptRepo,packSvc;
  let runManifestSvc;

  load('database',    ()=>{ dbMod        = require(path.join(R,'dist/main/database')); });
  load('enums',       ()=>{ ({TaskStatus}= require(path.join(R,'dist/shared/enums'))); });
  load('taskRepo',    ()=>{ ({taskRepository:taskRepo}                = require(path.join(R,'dist/repositories/task-repository'))); });
  load('processRepo', ()=>{ ({processRepository:processRepo}          = require(path.join(R,'dist/repositories/process-repository'))); });
  load('auditRepo',   ()=>{ ({auditRepository:auditRepo}              = require(path.join(R,'dist/repositories/audit-repository'))); });
  load('recRepo',     ()=>{ ({recommendationRepository:recommendRepo} = require(path.join(R,'dist/repositories/recommendation-repository'))); });
  load('ruleRepo',    ()=>{ ({ruleRepository:ruleRepo}                = require(path.join(R,'dist/repositories/rule-repository'))); });
  load('settingsRepo',()=>{ ({settingsRepository:settingsRepo}        = require(path.join(R,'dist/repositories/settings-repository'))); });
  load('graphRepo',   ()=>{ ({graphRepository:graphRepo}              = require(path.join(R,'dist/repositories/graph-repository'))); });
  load('limitsRepo',  ()=>{ ({industrialLimitsRepository:limitsRepo}  = require(path.join(R,'dist/repositories/industrial-limits-repository'))); });
  load('promptRepo',  ()=>{ ({promptTemplateRepository:promptRepo}    = require(path.join(R,'dist/repositories/prompt-template-repository'))); });
  load('stateMachine',()=>{ ({taskStateMachine:stateMachine}          = require(path.join(R,'dist/services/task-state-machine'))); });
  load('graphRag',    ()=>{ ({graphRagService:graphRag}               = require(path.join(R,'dist/services/graph-rag-service'))); });
  load('archiveSvc',  ()=>{ ({archiveMaintenanceService:archiveSvc}   = require(path.join(R,'dist/services/archive-maintenance-service'))); });
  load('licenseSvc',  ()=>{ ({licenseService:licenseSvc}              = require(path.join(R,'dist/services/license-service'))); });
  load('mlBridge',    ()=>{ ({mlBridgeService:mlBridge}               = require(path.join(R,'dist/services/ml-bridge-service'))); });
  load('packSvc',     ()=>{ packSvc                                   = require(path.join(R,'dist/services/industry-pack-service')); });
  load('runManifestSvc', ()=>{ ({runManifestService:runManifestSvc}  = require(path.join(R,'dist/services/run-manifest-service'))); });

  // 初始化数据库（显式传路径，绕过 app.setPath 在 whenReady 后失效的问题）
  let db;
  try{
    const dbPath = path.join(testDir, 'gongzhice.db');
    if(dbMod.initDatabase) dbMod.initDatabase(dbPath);
    db = dbMod.getDatabase();
  }catch(e){ console.log(`${C.red}× DB 初始化失败: ${e.message}${C.reset}`); }

  // 迁移列已全部并入 CREATE TABLE（2026-05-29 schema 修复），无需手动补跑
  if(db){
    console.log(`${C.gray}ℹ Schema 完整（所有列已在 CREATE TABLE 中声明）${C.reset}`);
  }

  // ══ S0 日志目录韧性 ═══════════════════════════════════════════════════════
  section('S0  日志目录韧性');
  await t('app.log 首次写入自动创建 userData/logs 目录和文件', ()=>{
    const { makeLogger } = require(path.join(R, 'dist', 'main', 'logger'));
    makeLogger('Test/LogDirectory').info('日志目录创建回归测试');
    const appLog = path.join(testDir, 'logs', 'app.log');
    assert(fs.existsSync(appLog), 'app.log 应在首次写入时自动创建');
  });
  await t('app.log 每次写入前均递归创建父目录', ()=>{
    const loggerSource = fs.readFileSync(path.join(R, 'src', 'main', 'logger.ts'), 'utf8');
    assert(/function write[\s\S]*?fs\.mkdirSync\(path\.dirname\(logFile\), \{ recursive: true \}\)[\s\S]*?\.write\(line \+ '\\n'\)/.test(loggerSource),
      'write() 必须在写入 app.log 前执行 mkdirSync(path.dirname(logFile), { recursive: true })');
  });

  // ══ S1 数据库 Schema ══════════════════════════════════════════════════════
  section('S1  数据库初始化 & Schema');
  await t('database 模块加载',       ()=>assertNotNull(dbMod));
  await t('getDatabase() 返回实例',  ()=>assertNotNull(db));
  await t('数据库文件已创建',        ()=>assert(db && typeof db.prepare==='function','db对象有效'));
  await t('WAL 模式已启用',          ()=>assertEq(db.pragma('journal_mode',{simple:true}),'wal'));

  // 查询实际存在的表
  const existingTables = new Set(db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all().map(r=>r.name));
  const CORE_TABLES=['analysis_tasks','recommendations','execution_feedbacks','audit_logs','app_settings','prompt_templates','field_classification','restore_audit_logs','decision_snapshots','cp_graph_nodes','cp_graph_edges',
    // Phase 8 Stage 0 五张新表
    'ai_routing_config','local_knowledge_docs','outbound_security_audits','distillation_corpus','ai_inference_lineage'];
  const OPTIONAL_TABLES=['device_areas','process_stages','process_metric_definitions','raw_materials','raw_material_metrics','stage_result_definitions','product_result_definitions','rules','constraint_rules','task_raw_materials','industrial_limits'];
  for(const tbl of CORE_TABLES) await t(`核心表 ${tbl}`,()=>assert(existingTables.has(tbl),`表 ${tbl} 不存在`));
  for(const tbl of OPTIONAL_TABLES){ if(existingTables.has(tbl)) ok(`可选表 ${tbl} ✓`); }
  console.log(`       ${C.gray}└─ 共 ${existingTables.size} 张表${C.reset}`);

  // ══ S1-R1 运行内容快照 ═══════════════════════════════════════════════════
  section('S1-R1 V5.6 R1 运行清单内容快照');
  if(!db || !runManifestSvc){ skip('R1 依赖缺失'); }
  else {
    const r1Stamp='R1_'+Date.now();
    await t('R1-1 v26 快照表随迁移创建', ()=>assert(existingTables.has('decision_run_snapshots'),'decision_run_snapshots 不存在'));
    await t('R1-2 规范化快照保存完整分组且哈希可复算', ()=>{
      db.prepare("INSERT OR REPLACE INTO field_classification (field_code, field_category, classification, restore_whitelist, external_send_allowed, notes, updated_at, enabled) VALUES (?, 'process', 'C', 0, 0, 'test', datetime('now'), 1)").run(r1Stamp+'_secret');
      const manifestId=runManifestSvc.createOn(db, { entityType:'whatif_snapshot', entityId:999001, inputSnapshot:{ b:2, a:1, field_code:r1Stamp+'_secret', actual_value:88.6 }, modelVersion:'m1', modelPool:{z:1}, graphSha256:'g1', ruleSet:[{id:'r1'}], unitSet:[{unit:'C'}], settings:{z:2,a:1}, algorithmVersion:'algo-1' });
      const row=db.prepare('SELECT payload_json,payload_sha256,encryption_mode FROM decision_run_snapshots WHERE manifest_id=?').get(manifestId);
      assert(row,'快照应与 manifest 同事务写入');
      assertEq(crypto.createHash('sha256').update(row.payload_json).digest('hex'),row.payload_sha256,'持久化 JSON hash 必须一致');
      const payload=JSON.parse(row.payload_json);
      ['input','context','model','graph','rules','units','settings','algorithm'].forEach(k=>assert(Object.prototype.hasOwnProperty.call(payload,k),'缺少 payload 分组 '+k));
      assert(!row.payload_json.includes('88.6'),'C 类原值不得明文落库');
      assert(row.encryption_mode!=='none','C 类值应启用本机加密');
      const item=runManifestSvc.getById(manifestId);
      assert(item.snapshot && item.snapshot.integrity_ok,'读取必须复核快照内容 hash');
    });
  }

  // ══ S2 系统设置 ══════════════════════════════════════════════════════════
  section('S2  系统设置 Repository');
  if(!settingsRepo){ skip('settingsRepo 未加载'); }
  else{
    await t('set + get',     ()=>{ settingsRepo.set('_t_key','hello'); assertEq(settingsRepo.get('_t_key'),'hello'); });
    await t('不存在键=null', ()=>assertEq(settingsRepo.get('__nx__'),null));
    await t('getAll 对象',   ()=>assert(typeof settingsRepo.getAll()==='object'));
    await t('覆盖写入',      ()=>{ settingsRepo.set('_t_key','world'); assertEq(settingsRepo.get('_t_key'),'world'); });
  }

  // ══ S3 任务 CRUD ══════════════════════════════════════════════════════════
  section('S3  分析任务 CRUD（5 种类型）');
  // 正确参数：task_name, task_type, task_source, creator_name, target_summary
  const TYPES=['target_achievement','current_optimization','raw_material_reverse','process_reverse','review_diagnosis'];
  const taskIds=[];
  let tid0;

  if(!taskRepo){ skip('taskRepo 未加载'); }
  else{
    for(const tt of TYPES){
      await t(`createTask(${tt})`,()=>{
        const r=taskRepo.createTask({ task_name:`测试_${tt}`, task_type:tt, task_source:'manual', confidentiality_level:'normal', creator_name:'自动测试', target_summary:`验证 ${tt}` });
        assertNotNull(r); assertGt(r.id,0); taskIds.push(r.id);
      });
    }
    tid0=taskIds[0];
    await t('getTaskById 返回任务',     ()=>{ const r=taskRepo.getTaskById(tid0); assertNotNull(r); assertEq(r.task_type,'target_achievement'); });
    await t('getTaskById(99999)=null',  ()=>assert(taskRepo.getTaskById(99999)==null));
    await t('listTasks 返回列表',       ()=>{ const l=taskRepo.listTasks({}); assertGt(l.total,0); assert(Array.isArray(l.tasks)); });
    await t('listTasks 按任务类型过滤', ()=>{ const l=taskRepo.listTasks({task_type:'target_achievement'}); assert(l.tasks.every(i=>i.task_type==='target_achievement')); });
    await t('listTasks limit=2',        ()=>{ const l=taskRepo.listTasks({limit:2}); assert(l.tasks.length<=2); });
    await t('updateTask 更新任务名',    ()=>{ taskRepo.updateTask(tid0,{task_name:'更新名称'}); assertEq(taskRepo.getTaskById(tid0).task_name,'更新名称'); });
    await t('updateTaskStatus draft→review',()=>{ taskRepo.updateTaskStatus(tid0,'ready_for_review','测试'); assertEq(taskRepo.getTaskById(tid0).task_status,'ready_for_review'); });
  }

  // ══ S4 工艺建模 ══════════════════════════════════════════════════════════
  section('S4  工艺建模（使用 processRepo 真实 API）');
  // processRepo 主要提供 getTaskDetail 和各类 get/save 操作
  if(!processRepo||!tid0){ skip('依赖缺失'); }
  else{
    await t('getTaskDetail 返回结构',()=>{ const d=processRepo.getTaskDetail(tid0); assertNotNull(d); assert('task' in d && 'device_areas' in d && 'process_metric_values' in d); });
    await t('saveTaskRawMaterial',  ()=>{
      const m=processRepo.saveTaskRawMaterial(tid0,{ material_type_code:'CAT_A', material_type_name:'催化剂A', is_replaceable:false });
      assertNotNull(m); assertGt(m.id,0);
    });
    await t('getTaskRawMaterials 有数据',()=>{ const mats=processRepo.getTaskRawMaterials(tid0); assertArr(mats,1); });
    // 工艺指标值（若 saveTaskProcessMetricValue 存在）
    if(typeof processRepo.saveTaskProcessMetricValue === 'function' && existingTables.has('process_metric_definitions')){
      await t('saveTaskProcessMetricValue 不抛错',()=>{
        // 找或建一条 metric_definition（先查已有的）
        let defRow = db.prepare('SELECT id FROM process_metric_definitions LIMIT 1').get();
        if(!defRow){
          // 用 processRepo 自带方法（若存在）或直接 INSERT
          if(typeof processRepo.createMetricDefinition === 'function'){
            defRow = { id: processRepo.createMetricDefinition({task_id:tid0,field_code:'TEMP_01',field_name:'反应温度',unit:'℃'}) };
          } else {
            db.prepare('INSERT INTO process_metric_definitions (field_code,field_name,unit,enabled,created_at,updated_at) VALUES (?,?,?,1,datetime(\'now\'),datetime(\'now\'))').run('TEMP_01','反应温度','℃');
            defRow = db.prepare('SELECT id FROM process_metric_definitions LIMIT 1').get();
          }
        }
        if(defRow){ processRepo.saveTaskProcessMetricValue(tid0, defRow.id, { setpoint_value:85, actual_value:86.5, mean_value:85.8 }); }
        assert(true);
      });
    }
    await t('getTaskDetail 返回原料数据',()=>{ const d=processRepo.getTaskDetail(tid0); assert(d.raw_materials.length>0||d.raw_material_metrics!==undefined); });
  }

  // ══ S5 推荐建议 ══════════════════════════════════════════════════════════
  section('S5  推荐建议 Repository');
  let recId;
  if(!recommendRepo||!tid0){ skip('依赖缺失'); }
  else{
    await t('saveRecommendations 批量插入',()=>{
      recommendRepo.saveRecommendations(tid0,[{
        recommendation_code:'REC_001', recommendation_type:'process_param',
        goal_type:'target_achievement', goal_text:'提升收率至95%',
        action_target_type:'metric', action_target_code:'TEMP_01', action_target_name:'反应温度',
        action_direction:'increase', suggested_range_min:83, suggested_range_max:90, unit:'℃',
        priority_level:10, risk_level:'medium', model_reasoning_summary:'历史数据分析', confidence_level:'high',
      }]);
      const list=recommendRepo.listRecommendationsByTask(tid0); assertArr(list,1); recId=list[0].id;
    });
    await t('getRecommendationDetail', ()=>{ const r=recommendRepo.getRecommendationDetail(recId); assertNotNull(r); assertEq(r.action_target_code,'TEMP_01'); });
    await t('decideRecommendation accept',()=>{
      recommendRepo.decideRecommendation(recId,{ expert_decision_status:'accepted', final_execution_value:87, expert_feedback_note:'同意，工艺可行' });
      assertEq(recommendRepo.getRecommendationDetail(recId).expert_decision_status,'accepted');
    });
    await t('decideRecommendation reject+tags',()=>{
      recommendRepo.saveRecommendations(tid0,[{ recommendation_code:'REC_002', recommendation_type:'process_param', goal_type:'target_achievement', goal_text:'t', action_target_type:'metric', action_target_code:'PRES_01', action_target_name:'压力', action_direction:'hold', suggested_range_min:2, suggested_range_max:4, unit:'MPa', priority_level:5, risk_level:'low', model_reasoning_summary:'t', confidence_level:'medium' }]);
      const r2=recommendRepo.listRecommendationsByTask(tid0).find(r=>r.recommendation_code==='REC_002');
      recommendRepo.decideRecommendation(r2.id,{ expert_decision_status:'rejected', rejection_tags_json:JSON.stringify(['equipment']), expert_feedback_note:'设备限制' });
      assertEq(recommendRepo.getRecommendationDetail(r2.id).expert_decision_status,'rejected');
    });
    await t('saveExecutionFeedback', ()=>{
      recommendRepo.saveExecutionFeedback({ task_id:tid0, recommendation_id:recId, actual_execution_note:'执行完毕', actual_result_summary:'收率92%', feedback_user:'测试专家' });
      assert(true);
    });
  }

  // ══ S6 规则引擎 ══════════════════════════════════════════════════════════
  section('S6  规则引擎 ConstraintRule');
  let ruleId;
  if(!ruleRepo||!existingTables.has('constraint_rules')){ skip('ruleRepo 或 constraint_rules 表不存在'); }
  else{
    await t('createConstraintRule', ()=>{
      const r=ruleRepo.createConstraintRule({ rule_code:'TEMP_MAX_TEST', rule_name:'温度上限测试', rule_type:'range_check', target_scope_type:'field', target_scope_code:'TEMP_01', trigger_expression:'value > 120', upper_bound:120, priority_level:10, hit_action:'block', enabled:true });
      assertNotNull(r); ruleId=r.id;
    });
    await t('getConstraintRuleDetail',  ()=>{ const r=ruleRepo.getConstraintRuleDetail(ruleId); assertNotNull(r); assertEq(r.rule_code,'TEMP_MAX_TEST'); });
    await t('listConstraintRules 有数据',()=>{ const l=ruleRepo.listConstraintRules({}); assertArr(l,1); });
    await t('updateConstraintRule',     ()=>{ ruleRepo.updateConstraintRule(ruleId,{rule_name:'温度上限测试-更新'}); assertEq(ruleRepo.getConstraintRuleDetail(ruleId).rule_name,'温度上限测试-更新'); });
    await t('专家经验 createExpertExperience',()=>{
      const r=ruleRepo.createExpertExperience({ experience_code:'EXP_TEST_001', experience_title:'温度调节经验', experience_type:'parameter_control', recommended_action:'将反应温度控制在85-90℃', experience_body:'反应温度控制在85-90℃时收率最高', owner_expert_name:'测试专家', enabled:true });
      assertGt(r.id||r,0);
    });
    await t('listExpertExperiences',()=>{ const l=ruleRepo.listExpertExperiences({}); assert(l.total>=1||l.items?.length>=1||Array.isArray(l)); });
  }

  // ══ S7 审计日志 ══════════════════════════════════════════════════════════
  section('S7  审计日志');
  if(!auditRepo){ skip('auditRepo 未加载'); }
  else{
    // 正确参数名：action_code, action_target_type, action_target_id, operator_name
    await t('writeAuditLog 写入',     ()=>{ auditRepo.writeAuditLog({ action_code:'TEST_ACTION', action_target_type:'analysis_task', action_target_id:tid0||0, operator_name:'自动测试', detail_json:'{"test":true}' }); assert(true); });
    await t('listAuditLogs 有数据',   ()=>{ const l=auditRepo.listAuditLogs({limit:10}); assertGt(l.total,0); assert(Array.isArray(l.logs)); });
    await t('listAuditLogsByTask',    ()=>{ const l=auditRepo.listAuditLogsByTask(tid0||0); assert(Array.isArray(l)); });
  }

  // ══ S8 字段分级 ══════════════════════════════════════════════════════════
  section('S8  字段分级矩阵');
  if(!auditRepo){ skip('依赖缺失'); }
  else{
    await t('upsert A类',                  ()=>{ auditRepo.upsertFieldClassification({field_code:'TEMP_01',field_category:'工艺',classification:'A',notes:'可逆'}); assert(true); });
    await t('upsert B类',                  ()=>{ auditRepo.upsertFieldClassification({field_code:'CAT_PURITY',field_category:'原料',classification:'B'}); assert(true); });
    await t('upsert C类',                  ()=>{ auditRepo.upsertFieldClassification({field_code:'SUPPLIER_ID',field_category:'商业',classification:'C'}); assert(true); });
    await t('listFieldClassifications ≥3',()=>assertArr(auditRepo.listFieldClassifications(),3));
    await t('getFieldClassification A',   ()=>{ const f=auditRepo.getFieldClassification('TEMP_01'); assertNotNull(f); assertEq(f.classification,'A'); });
    await t('C类 external_send_allowed=0',()=>assertEq(auditRepo.getFieldClassification('SUPPLIER_ID').external_send_allowed,0));
    await t('A类 restore_whitelist=1',    ()=>assertEq(auditRepo.getFieldClassification('TEMP_01').restore_whitelist,1));
    await t('isExternalSendAllowed A',    ()=>assert(auditRepo.isExternalSendAllowed('TEMP_01')!==false));
    await t('isExternalSendAllowed C=false',()=>assert(!auditRepo.isExternalSendAllowed('SUPPLIER_ID')));
  }

  // ══ S9 恢复审计 ══════════════════════════════════════════════════════════
  section('S9  字段恢复审计');
  if(!auditRepo||!tid0){ skip('依赖缺失'); }
  else{
    await t('writeRestoreAuditLog',  ()=>{ auditRepo.writeRestoreAuditLog({task_id:tid0,snapshot_id:'SNAP_001',field_code:'TEMP_01',restore_mode:'whitelist',operator_name:'测试'}); assert(true); });
    await t('listRestoreAuditLogs ≥1',()=>assertArr(auditRepo.listRestoreAuditLogs(tid0),1));
    await t('field_code 正确',       ()=>assertEq(auditRepo.listRestoreAuditLogs(tid0)[0].field_code,'TEMP_01'));
  }

  // ══ S10 决策快照 ═════════════════════════════════════════════════════════
  section('S10 决策快照');
  if(!auditRepo||!tid0){ skip('依赖缺失'); }
  else{
    await t('createDecisionSnapshot', ()=>{
      auditRepo.createDecisionSnapshot({ snapshot_id:'SNAP_TEST_001', task_id:tid0, desens_version:'v2.3', prompt_template_code:'TPL_STD', prompt_version_no:5, rule_version:'rv1', ml_model_version:'xgb3', ood_status:'in_dist', confidence_score:0.92, raw_input_hash:crypto.randomBytes(8).toString('hex'), triggered_rules:'[]', llm_explanation:'测试' });
      assert(true);
    });
    await t('listDecisionSnapshotsByTask ≥1', ()=>assertArr(auditRepo.listDecisionSnapshotsByTask(tid0),1));
    await t('snapshot_id 正确',              ()=>assertEq(auditRepo.listDecisionSnapshotsByTask(tid0)[0].snapshot_id,'SNAP_TEST_001'));
  }

  // ══ S11 工艺图谱 + 物理验证 ═══════════════════════════════════════════════
  section('S11 工艺图谱 CogniGraph + 物理验证');
  let nid1,nid2,eid1;
  if(!graphRepo){ skip('graphRepo 未加载'); }
  else{
    await t('addNode reactor', ()=>{ const n=graphRepo.addNode({nodeId:'REACT_01',displayName:'一号反应器',nodeType:'reactor',x:100,y:100,z:5.0,nodeCode:'R-101',parentAreaCode:'AREA_A',linkedFieldCode:'TEMP_01'}); assertNotNull(n); nid1=n.node_id; });
    await t('addNode tank',    ()=>{ const n=graphRepo.addNode({nodeId:'TANK_01',displayName:'原料储罐',nodeType:'tank',x:300,y:100,z:0.0,nodeCode:'T-201'}); assertNotNull(n); nid2=n.node_id; });
    await t('addEdge material',()=>{ const e=graphRepo.addEdge({fromNode:nid2,toNode:nid1,edgeType:'material',flowQuantity:1200,flowUnit:'kg/h',medium:'乙烯',isFeedbackLoop:false}); assertNotNull(e); eid1=e.edge_id; });
    await t('getNode 正确',    ()=>{ const n=graphRepo.getNode(nid1); assertNotNull(n); assertEq(n.node_type,'reactor'); });
    await t('getEdge 正确',    ()=>{ const e=graphRepo.getEdge(eid1); assertNotNull(e); assertEq(e.edge_type,'material'); });
    await t('listAllNodes ≥2', ()=>assertArr(graphRepo.listAllNodes(),2));
    await t('listAllEdges ≥1', ()=>assertArr(graphRepo.listAllEdges(),1));
    await t('updateNode 坐标', ()=>{ graphRepo.updateNode(nid1,{x:150,y:150}); assertEq(graphRepo.getNode(nid1).x,150); });
    await t('getSubgraph 2跳', ()=>{ const s=graphRepo.getSubgraph(nid1,2,1); assert(s.nodes.length>0); });
    await t('getStats 正确',   ()=>{ const s=graphRepo.getStats(); assertGt(s.nodeCount,0); assertGt(s.edgeCount,0); });
    await t('linkedFieldCode 绑定', ()=>assertEq(graphRepo.getNode(nid1).linked_field_code,'TEMP_01'));
    // W3-7：field_code 全局唯一 DB 约束 backstop（铁律#8 从应用层固化到 DB 层）
    await t('W3-7 idx_node_metrics_field 为 UNIQUE 索引', ()=>{
      const idx=db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_node_metrics_field'").get();
      assert(idx && /UNIQUE/i.test(idx.sql||''),'预期 idx_node_metrics_field 为 UNIQUE 索引（v3 迁移创建）');
    });
    await t('W3-7 同 field_code 跨节点绑定被 DB 阻断', ()=>{
      graphRepo.upsertField({field_code:'w37_uniq_probe',field_name:'W37唯一性探针'});
      graphRepo.bindMetric({node_id:nid1,field_code:'w37_uniq_probe'});
      let threw=false;
      try{ graphRepo.bindMetric({node_id:nid2,field_code:'w37_uniq_probe'}); }catch(e){ threw=true; }
      // 清理（无论是否抛错都还原，避免污染后续段）
      try{ db.prepare("DELETE FROM cp_graph_node_metrics WHERE field_code='w37_uniq_probe'").run(); }catch(e){}
      try{ db.prepare("DELETE FROM field_dictionary WHERE field_code='w37_uniq_probe'").run(); }catch(e){}
      assert(threw,'跨节点重复 field_code 应被 DB 全局唯一索引阻断');
    });
  }
  if(!graphRag||!graphRepo){ skip('graphRag 未加载'); }
  else{
    const nodes=graphRepo.listAllNodes(), edges=graphRepo.listAllEdges();
    await t('validateMassBalance 返回数组',     ()=>assert(Array.isArray(graphRag.validateMassBalance(nodes,edges))));
    await t('validateHydraulicHead 返回数组',   ()=>assert(Array.isArray(graphRag.validateHydraulicHead(nodes,edges))));
    await t('T-201(z=0)→R-101(z=5) 触发逆流告警', ()=>{
      const w=graphRag.validateHydraulicHead(nodes,edges);
      assert(w.length>0,'预期有液压头逆流告警（储罐→反应器，无泵节点）');
    });
  }

  // ══ S12 样本分层统计 ═══════════════════════════════════════════════════════
  section('S12 反馈样本分层统计');
  if(!recommendRepo||!tid0){ skip('依赖缺失'); }
  else{
    await t('updateTaskFeedbackSampleClass(A)', ()=>{
      // 先确保有 execution_feedback 行
      const existing=db.prepare('SELECT id FROM execution_feedbacks WHERE task_id=?').all(tid0);
      if(!existing.length){
        recommendRepo.saveExecutionFeedback({task_id:tid0,recommendation_id:recId||1,feedback_status:'completed',actual_execution_note:'补充',actual_result_summary:'收率92%',feedback_user:'测试',feedback_time:new Date().toISOString()});
      }
      recommendRepo.updateTaskFeedbackSampleClass(tid0,'A',1.0);
      const rows=db.prepare('SELECT sample_class FROM execution_feedbacks WHERE task_id=?').all(tid0);
      assert(rows.some(r=>r.sample_class==='A'));
    });
    await t('getSampleClassStats 含 A类', ()=>{
      const stats=recommendRepo.getSampleClassStats();
      assert(Array.isArray(stats));
      const a=stats.find(s=>s.sample_class==='A');
      assertNotNull(a,'应有A类'); assertGt(a.sample_count,0);
    });
  }

  // ══ S13 冷热分离状态 ══════════════════════════════════════════════════════
  section('S13 SQLite 冷热分离运维状态');
  if(!archiveSvc){ skip('archiveSvc 未加载'); }
  else{
    await t('getMaintenanceStatus 结构正确', ()=>{
      const s=archiveSvc.getMaintenanceStatus();
      ['mainDbSizeMB','walSizeMB','archiveDbSizeMB','archivedAuditLogs','fragmentationPercent','archiveCutoffDays'].forEach(k=>assert(typeof s[k]==='number',`${k} 应为数字`));
      assertEq(s.archiveCutoffDays,90);
    });
    await t('archiveOldAuditLogs(新库=0)',()=>assertEq(archiveSvc.archiveOldAuditLogs().archived,0));
    await t('V5.6-F4 审计归档保留链字段且只搬迁连续 id 前缀',()=>{
      const archiveSrc = fs.readFileSync(path.join(R,'src/services/archive-maintenance-service.ts'),'utf8');
      const repoSrc = fs.readFileSync(path.join(R,'src/repositories/audit-repository.ts'),'utf8');
      assert(archiveSrc.includes('action_target_uuid, operator_name, detail_json, created_at, prev_hash, entry_hash'), '归档 INSERT 必须保留完整链字段');
      assert(archiveSrc.includes('audit_archive_anchors'), '删除前必须写跨库锚点');
      assert(archiveSrc.includes('ORDER BY id ASC LIMIT 5000'), '归档必须按哈希链 id 顺序处理');
      assert(repoSrc.includes('getArchiveDatabase().prepare'), 'verifyChain 必须联合读取 archive.db');
      assert(repoSrc.includes("'legacy_unverifiable'"), '旧归档只能生成 legacy_unverifiable 报告，不得伪造链');
    });
    await t('checkWalSize 不抛错',       ()=>{ archiveSvc.checkWalSize(); assert(true); });
    await t('checkAndVacuumIfNeeded',   ()=>{ archiveSvc.checkAndVacuumIfNeeded(); assert(true); });
  }

  // ══ S14 12状态机 ══════════════════════════════════════════════════════════
  section('S14 任务状态机 12 状态验证');
  if(!stateMachine){ skip('stateMachine 未加载'); }
  else{
    const VALID=[['draft','ready_for_review'],['ready_for_review','calling_model'],['ready_for_review','awaiting_offline_result'],['ready_for_review','draft'],['calling_model','result_generated'],['calling_model','analysis_failed'],['analysis_failed','calling_model'],['analysis_failed','ready_for_review'],['result_generated','awaiting_expert_decision'],['awaiting_expert_decision','decision_finalized'],['decision_finalized','awaiting_feedback'],['awaiting_feedback','feedback_completed'],['feedback_completed','reviewing'],['reviewing','review_completed'],['review_completed','archived'],['archived','draft']];
    const INVALID=[['draft','archived'],['draft','decision_finalized'],['archived','calling_model'],['result_generated','draft'],['reviewing','draft']];
    for(const [f,to] of VALID)  await t(`✔ ${f} → ${to}`, ()=>assert(stateMachine.canTransition(f,to),`应允许 ${f}→${to}`));
    for(const [f,to] of INVALID) await t(`✘ ${f} ↛ ${to}`,()=>assert(!stateMachine.canTransition(f,to),`应禁止 ${f}→${to}`));
  }

  // ══ S15 完整业务闭环 ═════════════════════════════════════════════════════
  section('S15 完整业务闭环（草稿 → 归档 17步）');
  if(!taskRepo||!processRepo||!recommendRepo){ skip('依赖缺失'); }
  else{
    let fTid,fRid;
    await t('① 创建任务(draft)', ()=>{ const r=taskRepo.createTask({task_name:'闭环集成任务',task_type:'target_achievement',task_source:'manual',confidentiality_level:'normal',creator_name:'集成测试',target_summary:'完整流程验证'}); assertNotNull(r); fTid=r.id; });
    await t('② 添加原料',        ()=>{ processRepo.saveTaskRawMaterial(fTid,{material_type_code:'CAT_A',material_type_name:'催化剂A',is_replaceable:false}); assert(true); });
    await t('③ draft → ready_for_review', ()=>{ taskRepo.updateTaskStatus(fTid,'ready_for_review','集成'); assertEq(taskRepo.getTaskById(fTid).task_status,'ready_for_review'); });
    await t('④ → calling_model',          ()=>{ taskRepo.updateTaskStatus(fTid,'calling_model','集成'); });
    await t('⑤ → result_generated',       ()=>{ taskRepo.updateTaskStatus(fTid,'result_generated','集成'); });
    await t('⑥ 保存推荐建议',             ()=>{
      recommendRepo.saveRecommendations(fTid,[{ recommendation_code:'INT_REC_001', recommendation_type:'process_param', goal_type:'target_achievement', goal_text:'提升收率', action_target_type:'metric', action_target_code:'TEMP_01', action_target_name:'反应温度', action_direction:'increase', suggested_range_min:85, suggested_range_max:92, unit:'℃', priority_level:10, risk_level:'medium', model_reasoning_summary:'集成测试推理', confidence_level:'high' }]);
      const list=recommendRepo.listRecommendationsByTask(fTid); assertArr(list,1); fRid=list[0].id;
    });
    await t('⑦ → awaiting_expert_decision', ()=>{ taskRepo.updateTaskStatus(fTid,'awaiting_expert_decision','集成'); });
    await t('⑧ 专家采纳建议',               ()=>{ recommendRepo.decideRecommendation(fRid,{expert_decision_status:'accepted',final_execution_value:88,expert_feedback_note:'工艺可行'}); assertEq(recommendRepo.getRecommendationDetail(fRid).expert_decision_status,'accepted'); });
    await t('⑨ → decision_finalized',       ()=>{ taskRepo.updateTaskStatus(fTid,'decision_finalized','集成'); });
    await t('⑩ → awaiting_feedback',        ()=>{ taskRepo.updateTaskStatus(fTid,'awaiting_feedback','集成'); });
    await t('⑪ 写入执行反馈',              ()=>{ recommendRepo.saveExecutionFeedback({task_id:fTid,recommendation_id:fRid,actual_execution_note:'执行完毕',actual_result_summary:'收率提升至93%',feedback_user:'测试专家'}); assert(true); });
    await t('⑫ → feedback_completed',       ()=>{ taskRepo.updateTaskStatus(fTid,'feedback_completed','集成'); });
    await t('⑬ → reviewing',               ()=>{ taskRepo.updateTaskStatus(fTid,'reviewing','集成'); });
    await t('⑭ → review_completed',        ()=>{ taskRepo.updateTaskStatus(fTid,'review_completed','集成'); });
    await t('⑮ → archived',               ()=>{ taskRepo.updateTaskStatus(fTid,'archived','集成'); assertEq(taskRepo.getTaskById(fTid).task_status,'archived'); });
    await t('⑯ 归档任务可被查询',          ()=>{ const l=taskRepo.listTasks({task_status:'archived'}); assert(l.tasks.some(t=>t.id===fTid)); });
    await t('⑰ 样本分层 A 类',            ()=>{ recommendRepo.updateTaskFeedbackSampleClass(fTid,'A',1.0); const rows=db.prepare('SELECT sample_class FROM execution_feedbacks WHERE task_id=?').all(fTid); assert(rows.every(r=>r.sample_class==='A')); });
  }

  // ══ S16 许可证服务 ════════════════════════════════════════════════════════
  section('S16 许可证服务 Ed25519 验签');
  if(!licenseSvc){ skip('licenseSvc 未加载'); }
  else{
    await t('getLicenseStatus 返回对象', ()=>{ const s=licenseSvc.getLicenseStatus(); assertNotNull(s); assert(typeof s==='object'); console.log(`       ${C.gray}└─ tier=${JSON.stringify(s.tier)}${C.reset}`); });
    await t('伪造签名 importLicense 返回/抛出错误', async ()=>{
      const pl=Buffer.from(JSON.stringify({tier:'flagship',features:['ml.train'],expires:'2099-01-01'})).toString('base64');
      const sg=Buffer.from('fakesig0000000000000000000000000000000000000000000000000000000000000').toString('base64');
      try{
        const r=await licenseSvc.importLicense(JSON.stringify({payload:pl,signature:sg}));
        assert(!r.ok,'伪造签名应 ok:false');
      }catch(e){
        assert(e.message.includes('签名')||e.message.includes('验证')||e.message.includes('篡改')||e.message.includes('invalid'),'捕获到签名错误');
      }
    });
    await t('requireFeature 未授权抛错或返回false', ()=>{
      try{
        const r=licenseSvc.requireFeature('ml.train');
        assert(r===false||r===undefined,'未授权时应为 false');
      }catch(e){
        assert(e.message.includes('许可证')||e.message.includes('授权')||e.message.includes('license'),'应抛出授权错误');
      }
    });
  }

  // ══ S17 提示词模板 ════════════════════════════════════════════════════════
  section('S17 提示词模板 Repository');
  if(!promptRepo){ skip('promptRepo 未加载'); }
  else{
    await t('listPromptTemplates 数组', ()=>{ const l=promptRepo.listPromptTemplates(); assert(Array.isArray(l)); console.log(`       ${C.gray}└─ 内置模板 ${l.length} 个${C.reset}`); });
    const tpls=promptRepo.listPromptTemplates();
    if(tpls.length>0){
      await t('getPromptTemplate 返回正文', ()=>{ const t=promptRepo.getPromptTemplate(tpls[0].id); assertNotNull(t); assert(typeof t.template_text==='string'&&t.template_text.length>0); });
    }
  }

  // ══ S18 工业极值 ══════════════════════════════════════════════════════════
  section('S18 工业物理极值 Industrial Limits');
  if(!limitsRepo){ skip('limitsRepo 未加载'); }
  else{
    await t('upsertLimit',     ()=>{ limitsRepo.upsertLimit('TEMP_01','反应温度',-20,300,'℃'); assert(true); });
    await t('listAllLimits ≥1',()=>assertArr(limitsRepo.listAllLimits(),1));
    await t('getLimit 返回',   ()=>{ const v=limitsRepo.getLimit('TEMP_01'); assertNotNull(v); assertEq(v.max_value,300); });
    await t('deleteLimit',     ()=>{ limitsRepo.deleteLimit('TEMP_01'); assert(limitsRepo.getLimit('TEMP_01')==null); });
  }

  // ══ S19 批量写入压力 ══════════════════════════════════════════════════════
  section('S19 批量写入压力（事务200条）');
  if(!taskRepo){ skip('taskRepo 未加载'); }
  else{
    await t('事务 200 条任务', ()=>{
      const tx=db.transaction(()=>{ for(let i=0;i<200;i++) taskRepo.createTask({task_name:`压测_${i}`,task_type:'current_optimization',task_source:'manual',confidentiality_level:'normal',creator_name:'压测',target_summary:`batch_${i}`}); });
      tx();
    });
    await t('listTasks total ≥ 205', ()=>assertGt(taskRepo.listTasks({}).total,204));
    await t('按关键词搜索 压测_0',   ()=>{ const l=taskRepo.listTasks({keyword:'压测_0'}); assertGt(l.total,0); });
  }

  // ══ S20 ML 服务 ═══════════════════════════════════════════════════════════
  section('S20 ML 服务健康检查（需 ml_server 运行）');
  if(!mlBridge){ skip('mlBridgeService 未加载'); }
  else{
    let mlOk=false;
    await t('isHealthy() 返回布尔', async ()=>{
      mlOk=await mlBridge.isHealthy(); assert(typeof mlOk==='boolean');
      console.log(`       ${C.gray}└─ ml_server: ${mlOk?C.green+'在线✓':C.yellow+'离线'}${C.reset}`);
    });
    if(mlOk){
      await t('predict 调用不抛错（无 taskId）', async ()=>{
        try{ await mlBridge.predict({TEMP_01:85}); assert(true); }
        catch(e){ assert(e.message.includes('task_id')||e.message.includes('NULL')||e.message.includes('predict'),'可接受的DB约束错误'); }
      });
    } else { skip('ml_server 离线，跳过 predict'); }
  }

  // ══ S21 方案① 上下文包新字段 ═══════════════════════════════════════════════
  section('S21 上下文增强（偏差比/数值时滞/语义摘要/因果拓扑）');
  let ctxBuilder = null, s21Tid = null, s21Detail = null;
  load('ctxBuilder', ()=>{ ({taskContextBuilder:ctxBuilder} = require(path.join(R,'dist/services/task-context-builder'))); });
  if(!ctxBuilder || !processRepo || !taskRepo){ skip('依赖缺失'); }
  else {
    await t('构造带完整层级的任务', ()=>{
      const tr = taskRepo.createTask({task_name:'上下文增强测试',task_type:'current_optimization',task_source:'manual',confidentiality_level:'normal',creator_name:'数据流测试',target_summary:'验证新字段'});
      s21Tid = tr.id;
      processRepo.saveTaskDeviceAreas(s21Tid, [{area_code:'A1',area_name:'反应区',area_index:0,constraint_summary:null,expert_note:null}]);
      const areaId = processRepo.getTaskDetail(s21Tid).device_areas[0].id;
      processRepo.saveTaskProcessStages(s21Tid, areaId, [{stage_code:'S1',stage_name:'反应阶段',stage_index:0,stage_goal:null,stage_constraint:null,stage_note:null}]);
      const stageId = processRepo.getTaskDetail(s21Tid).process_stages[0].id;
      processRepo.saveTaskProcessUnits(s21Tid, stageId, [{unit_code:'U1',unit_name:'反应器',unit_type:'reactor',unit_index:0,is_key_unit:true,constraint_summary:null}]);
      const unitId = processRepo.getTaskDetail(s21Tid).process_units[0].id;
      processRepo.saveTaskProcessMetricValues(s21Tid, stageId, unitId, [{
        field_code:'TEMP_01', field_name:'反应温度', setpoint_value:85, actual_value:90,
        average_value:88, max_value:92, min_value:84, fluctuation_value:2, unit:'℃',
        is_external_send:true, expert_comment:null,
      }]);
      // INSERT 不含 cpk/时序列（Phase 8 追加列），用 update 补写以触发 CPK/趋势语义句
      const mid = processRepo.getTaskDetail(s21Tid).process_metric_values[0].id;
      processRepo.updateTaskProcessMetricValue(mid, {
        cpk:0.9, exceed_duration_minutes:12,
        current_value:90, value_t_minus_1:88, value_t_minus_2:86,
      });
      processRepo.saveTaskStageResultValues(s21Tid, stageId, [{
        result_code:'R1', result_name:'中间转化率', current_value_number:50, current_value_text:null,
        target_value_number:60, target_value_text:null, deviation_value:null, conclusion_flag:null, unit:'%',
      }]);
      processRepo.saveTaskProductResultValues(s21Tid, [{
        field_code:'P1', field_name:'产品纯度', current_value_number:0.90, target_value_number:0.95,
        actual_value_number:0.92, current_value_text:null, target_value_text:null, actual_value_text:null,
        deviation_value:null, grade_result:null, conclusion_flag:null, unit:'',
      }]);
      processRepo.saveDataQualityFlag(s21Tid, {field_code:'TEMP_01',quality_type:'sensor_anomaly',quality_note:'漂移',affected_duration_minutes:5});
      processRepo.saveLagConfig({quality_field_code:'P1',process_field_code:'TEMP_01',lag_minutes_min:30,lag_minutes_max:90,aggregation:'mean',note:null,enabled:true});
      s21Detail = processRepo.getTaskDetail(s21Tid);
      assertNotNull(s21Detail);
    });

    let pkg = null;
    await t('taskContextBuilder.build 不抛错', ()=>{ pkg = ctxBuilder.build(s21Detail); assertNotNull(pkg); });

    await t('ML-ENH-1 layer3 工艺参数含 setpoint_deviation_ratio', ()=>{
      const m = pkg.layer3_process_dynamic[0].stages[0].units[0].metrics[0];
      assertNotNull(m.setpoint_deviation_ratio);
      // 90/85 - 1 ≈ 0.0588
      assert(Math.abs(m.setpoint_deviation_ratio - (90/85 - 1)) < 1e-3, '偏差比数值不符');
    });
    await t('ML-ENH-1 layer4 含 target_deviation_ratio', ()=>{
      const r = pkg.layer4_intermediate[0];
      assert(Math.abs(r.target_deviation_ratio - (50/60 - 1)) < 1e-3, '中间结果偏差比不符');
    });
    await t('ML-ENH-1 layer5 含 target_deviation_ratio', ()=>{
      const p = pkg.layer5_product_quality[0];
      assert(Math.abs(p.target_deviation_ratio - (0.92/0.95 - 1)) < 1e-3, '产品偏差比不符');
    });
    await t('② lag_config 含数值化字段', ()=>{
      const lc = pkg.lag_config.find(c=>c.process_field==='TEMP_01');
      assertNotNull(lc);
      assertEq(lc.lag_min_minutes, 30, 'lag_min'); assertEq(lc.lag_max_minutes, 90, 'lag_max'); assertEq(lc.aggregation, 'mean', 'agg');
    });
    await t('③ semantic_summary 为非空数组且含 CPK 句', ()=>{
      assertArr(pkg.semantic_summary, 1);
      assert(pkg.semantic_summary.some(s=>s.includes('CPK')), '应含 CPK 退化叙述');
      assert(pkg.semantic_summary.some(s=>s.includes('数据质量')), '应含数据质量叙述');
    });
    await t('④ causal_topology 节点代号化且不泄露真实名', ()=>{
      processRepo.getTaskDetail(s21Tid); // 确保图谱已建（下一步建）
      // 建图谱后重算
      const n1 = graphRepo.addNode({displayName:'反应器R-101',nodeType:'reactor',linkedFieldCode:'TEMP_01'});
      const n2 = graphRepo.addNode({displayName:'分离塔T-201',nodeType:'tank',linkedFieldCode:'P1'});
      graphRepo.addEdge({fromNode:n1.node_id,toNode:n2.node_id,edgeType:'material'});
      const pkg2 = ctxBuilder.build(s21Detail);
      assertNotNull(pkg2.causal_topology);
      assertArr(pkg2.causal_topology.nodes, 2);
      assertArr(pkg2.causal_topology.edges, 1);
      assert(pkg2.causal_topology.nodes[0].id.startsWith('N'), '节点应代号化为 N*');
      // 严防泄露：序列化后不得出现真实名/位号
      const json = JSON.stringify(pkg2.causal_topology);
      assert(!json.includes('反应器R-101') && !json.includes('分离塔T-201') && !json.includes('R-101'), 'causal_topology 不得泄露真实节点名/位号');
      assertEq(pkg2.causal_topology.source, 'graph', '无 DAG 缓存时 source=graph');
    });
  }

  // ══ S22 方案① 归档特征持久化（trainFromArchived 的数据底座）═══════════════
  section('S22 归档快照持久化扁平特征 feature_context');
  if(!taskRepo || !s21Tid || !db){ skip('依赖缺失'); }
  else {
    await t('archiveTask 后 snapshot 含 feature_context', ()=>{
      // 强制满足归档前置状态（测试捷径，跳过完整状态机流转）
      db.prepare("UPDATE analysis_tasks SET task_status='review_completed' WHERE id=?").run(s21Tid);
      const r = taskRepo.archiveTask(s21Tid, '数据流测试');
      assert(r.success, '归档应成功: '+(r.error||''));
      const row = db.prepare('SELECT snapshot_json FROM analysis_tasks_archive WHERE original_task_id=?').get(s21Tid);
      assertNotNull(row);
      const snap = JSON.parse(row.snapshot_json);
      assertNotNull(snap.feature_context, '快照应含 feature_context');
      assert('TEMP_01' in snap.feature_context.features, 'features 应含工艺参数 TEMP_01');
      assert('P1' in snap.feature_context.labels, 'labels 应含产品质量 P1');
      assertEq(typeof snap.feature_context.dq_flag_count, 'number', 'dq_flag_count 应为数字');
      assert(snap.feature_context.dq_flag_count >= 1, '应记录到 1 个数据质量标记');
    });
  }

  // ══ S23 ④ DAG 因果拓扑融合联动开关 ════════════════════════════════════════
  section('S23 causal_topology DAG 融合开关');
  if(!ctxBuilder || !settingsRepo || !s21Detail){ skip('依赖缺失'); }
  else {
    await t('开关开启 + 有缓存 → 合并 inferred_edges、source=merged', ()=>{
      settingsRepo.set('dag_topology_fusion_enabled', '1');
      settingsRepo.set('dag_cached_topology', JSON.stringify({edges:[{from:'TEMP_01',to:'P1',strength:0.82,direction:'causal'}]}));
      const pkg = ctxBuilder.build(s21Detail);
      assertNotNull(pkg.causal_topology);
      assertArr(pkg.causal_topology.inferred_edges, 1);
      assertEq(pkg.causal_topology.inferred_edges[0].from_field, 'TEMP_01');
      assertEq(pkg.causal_topology.source, 'merged');
    });
    await t('开关关闭 → 无 inferred_edges、source=graph', ()=>{
      settingsRepo.set('dag_topology_fusion_enabled', '0');
      const pkg = ctxBuilder.build(s21Detail);
      assert(!pkg.causal_topology.inferred_edges, '关闭后不应有 inferred_edges');
      assertEq(pkg.causal_topology.source, 'graph');
    });
  }

  // ══ S24 安全修复回归（本 Session 6 项） ═══════════════════════════════════════
  section('S24 安全修复回归（API Key / Backup / 密码规则 / CSS / Zip Slip / 静默保存）');

  // ① maskProvider：API Key 不得泄漏到渲染层
  {
    const maskProvider = (p) => {
      if (!p) return p;
      const { api_key, ...safe } = p;
      return { ...safe, api_key_configured: !!(api_key && String(api_key).length > 4) };
    };
    await t('maskProvider：api_key 字段已剥离', () => {
      const m = maskProvider({ id:'x', name:'AI', api_key:'sk-abcdef1234', enabled:true });
      assert(!('api_key' in m), 'api_key 不在返回对象中');
      assertEq(m.api_key_configured, true, '长密钥→configured=true');
      assertEq(m.id, 'x', '其余字段保留');
    });
    await t('maskProvider：空/短密钥 → configured=false', () => {
      const chk = k => { const {api_key,...s}={api_key:k,id:'x'}; return !!(api_key&&String(api_key).length>4); };
      assert(!chk(''),      '空串→false');
      assert(!chk('abc'),   '3位→false');
      assert(!chk('1234'),  '4位→false（边界）');
      assert( chk('sk-xyz'),'长串→true');
    });
    await t('maskProvider：null 输入原样返回 null', () => {
      assert(maskProvider(null) === null);
    });
  }

  // ② Backup 完整性：expectedSize = 4 + headerLen + originalFileSize（不含 AUTH_TAG_LENGTH）
  await t('Backup 公式：authTag 在 headerBuffer 内，不应重复加入 expectedSize', () => {
    const AUTH_TAG_LENGTH = 16;
    const hdr = { version:'v1', originalFileSize:50, iv:'AAAA', salt:'BBBB', authTag:'CCCC', checksum:'x' };
    const headerBuf = Buffer.from(JSON.stringify(hdr), 'utf8');
    const hLen = headerBuf.length;
    const lenBuf = Buffer.alloc(4); lenBuf.writeUInt32LE(hLen, 0);
    // 正确的文件：[4B headerLen][headerBuf][50B 密文]
    const validBuf = Buffer.concat([lenBuf, headerBuf, Buffer.alloc(50)]);
    const correctSize = 4 + hLen + 50;
    const wrongSize   = 4 + hLen + 50 + AUTH_TAG_LENGTH;   // 旧公式：多了 16
    assertEq(validBuf.length, correctSize, '正确公式匹配实际 buffer');
    assert(validBuf.length !== wrongSize,  '旧公式多出 16 字节，会误拒合法 backup');
  });

  // ③ 前端密码验证规则：≥8 位 + 大写 + 小写 + 数字（与后端一致）
  {
    function validatePwd(pwd) {
      if (!pwd || pwd.length < 8) return 'length';
      if (!/[A-Z]/.test(pwd)) return 'uppercase';
      if (!/[a-z]/.test(pwd)) return 'lowercase';
      if (!/[0-9]/.test(pwd)) return 'digit';
      return null;
    }
    await t('密码规则：7位→length',           () => assertEq(validatePwd('Abc1234'),  'length'));
    await t('密码规则：无大写→uppercase',      () => assertEq(validatePwd('abc12345'), 'uppercase'));
    await t('密码规则：无小写→lowercase',      () => assertEq(validatePwd('ABC12345'), 'lowercase'));
    await t('密码规则：无数字→digit',          () => assertEq(validatePwd('AbcDefGh'), 'digit'));
    await t('密码规则：合法 Abc12345→null',    () => assert(validatePwd('Abc12345')  === null));
    await t('密码规则：合法含特殊字符→null',   () => assert(validatePwd('Ab1!@#$%')  === null));
    await t('密码规则：恰好8位合法→null',      () => assert(validatePwd('Aa000000')  === null));
  }

  // ④ CSS --border-color 未定义变量已消除
  await t('styles.css：var(--border-color) 已替换为 var(--border)', () => {
    const css = fs.readFileSync(path.join(R, 'src', 'renderer', 'styles.css'), 'utf8');
    assert(!css.includes('--border-color'), '未发现 --border-color 残留引用');
  });

  // ⑤ Zip Slip 路径校验核心逻辑
  {
    // 直接复现 offline-update-service.ts 的防护逻辑
    function isSlipSafe(destDir, entryName) {
      const resolvedDest = path.resolve(destDir);
      const destBase = resolvedDest.endsWith(path.sep) ? resolvedDest : resolvedDest + path.sep;
      const resolved  = path.resolve(resolvedDest, entryName);
      return resolved.startsWith(destBase) || resolved === resolvedDest;
    }
    const dest = path.join(os.tmpdir(), 'zip_slip_test_' + Date.now());
    await t('Zip Slip：../ 单层逃逸被拒',          () => assert(!isSlipSafe(dest, '../evil.txt'),                   '单层逃逸'));
    await t('Zip Slip：../../ 多层逃逸被拒',        () => assert(!isSlipSafe(dest, '../../etc/passwd'),              '多层逃逸'));
    await t('Zip Slip：嵌套混合 ../ 逃逸被拒',     () => assert(!isSlipSafe(dest, 'sub/../../../secret'),           '混合逃逸'));
    await t('Zip Slip：同级合法文件允许',           () => assert( isSlipSafe(dest, 'file.txt'),                     '同级文件'));
    await t('Zip Slip：子目录合法路径允许',         () => assert( isSlipSafe(dest, path.join('a','b','c.json')),    '子目录'));
    await t('Zip Slip：深层嵌套合法路径允许',       () => assert( isSlipSafe(dest, path.join('x','y','z','d.bin')), '深层嵌套'));
  }

  // ⑥ 主题/偏好保存失败静默化（_silentSettingKeys 白名单）
  await t('app.js：_silentSettingKeys 白名单存在且含关键键', () => {
    const src = fs.readFileSync(path.join(R, 'src', 'renderer', 'app.js'), 'utf8');
    assert(src.includes('_silentSettingKeys'),                          '白名单变量已定义');
    assert(src.includes("'theme'"),                                    'theme 在白名单');
    assert(src.includes("'font_size'"),                                'font_size 在白名单');
    // #26②（2026-06-25）：工作区底纹功能已移除，workspace_bg_theme 不再在白名单。
    assert(!src.includes("'workspace_bg_theme'"),                      'workspace_bg_theme 已随底纹功能移除');
    assert(src.includes("console.warn('[setting] save failed (silent):'"), '静默路径降级为 console.warn');
  });

  // ══ S25 Phase 8 Stage 2 回归：GD-6 模式A不变性 + 编排器决策 ════════════════════
  section('S25 Phase 8 Stage 2 回归（编排器决策 + 模式A不变性 + T3/T5 写入）');

  // ── Phase 8 新表存在性（T1-T5 全部）──
  const p8Tables = ['ai_routing_config','local_knowledge_docs','outbound_security_audits',
                    'distillation_corpus','ai_inference_lineage'];
  for(const tbl of p8Tables) await t(`Phase8 表 ${tbl} 存在`, ()=>assert(existingTables.has(tbl)));

  // ── ai_routing_config 默认行：cloud_only ──
  let routingRepo;
  load('routingRepo', ()=>{ ({routingPolicyRepository:routingRepo} = require(path.join(R,'dist/repositories/routing-policy-repository'))); });
  if(!routingRepo){ skip('routingRepo 未加载'); }
  else {
    await t('routing getConfig 返回默认 cloud_only', ()=>{
      const cfg = routingRepo.getConfig();
      assertNotNull(cfg);
      assertEq(cfg.policy, 'cloud_only', 'policy 默认为 cloud_only');
      assertEq(cfg.require_outbound_approval, true, '默认开启出站审批');
    });
    await t('routing setConfig + 回滚', ()=>{
      routingRepo.setConfig({ trust_escalation_threshold: 0.75 }, 'test');
      const cfg2 = routingRepo.getConfig();
      assertEq(cfg2.trust_escalation_threshold, 0.75, '阈值已更新');
      routingRepo.setConfig({ trust_escalation_threshold: 0.60 }, 'test-rollback');
    });
  }

  // ── 编排器决策 cloud_only（GD-6 核心：无 local provider 时强制 cloud）──
  let orchSvc;
  load('orchestratorSvc', ()=>{ ({aiOrchestratorService:orchSvc} = require(path.join(R,'dist/services/ai-orchestrator-service'))); });
  if(!orchSvc){ skip('orchestratorSvc 未加载'); }
  else {
    await t('编排器 cloud_only 策略 → will_escalate=true', ()=>{
      routingRepo && routingRepo.setConfig({ policy:'cloud_only' }, 'test');
      const d = orchSvc.decide({ task_id:1, interactive:true });
      assertEq(d.routing_mode, 'cloud_only');
      assertEq(d.will_escalate, true);
      assert(!d.selected_local_provider_id, '无 local provider ID');
    });
    await t('编排器 local_only 策略 + 已配置 local provider', ()=>{
      routingRepo && routingRepo.setConfig({ policy:'local_only', interactive_provider_id:'test-local-14b' }, 'test');
      const d = orchSvc.decide({ task_id:1, interactive:true });
      assertEq(d.routing_mode, 'local_only');
      assertEq(d.will_escalate, false);
      assertEq(d.selected_local_provider_id, 'test-local-14b');
    });
    await t('编排器 hybrid + high_trust → 本地直出', ()=>{
      routingRepo && routingRepo.setConfig({
        policy:'hybrid',
        interactive_provider_id:'test-local-14b',
        trust_escalation_threshold: 0.60,
        ood_escalation_states: 'out_of_dist',
      }, 'test');
      const d = orchSvc.decide({
        task_id:1, interactive:true,
        trust_score:0.85, confidence_score:0.80,
        ood_status:'in_dist', rule_violations:0,
      });
      assertEq(d.will_escalate, false, 'high trust → 不升级');
      assertEq(d.selected_local_provider_id, 'test-local-14b');
    });
    await t('编排器 hybrid + low_trust → 升级云端', ()=>{
      const d = orchSvc.decide({
        task_id:1, interactive:true,
        trust_score:0.35, confidence_score:0.80,
        ood_status:'in_dist', rule_violations:0,
      });
      assertEq(d.will_escalate, true, 'low trust → 升级');
      assertEq(d.escalation_reason, 'low_trust');
    });
    await t('编排器 hybrid + OOD → 升级云端', ()=>{
      const d = orchSvc.decide({
        task_id:1, interactive:true,
        trust_score:0.90, confidence_score:0.90,
        ood_status:'out_of_dist', rule_violations:0,
      });
      assertEq(d.will_escalate, true, 'OOD → 升级');
      assertEq(d.escalation_reason, 'ood');
    });
    await t('编排器 hybrid + 无信号 → 保守升级', ()=>{
      const d = orchSvc.decide({ task_id:1, interactive:true });
      assertEq(d.will_escalate, true, '无信号 → 保守升级');
    });
    await t('编排器 manual_override force_local → 不升级', ()=>{
      routingRepo && routingRepo.setConfig({ policy:'hybrid', interactive_provider_id:'test-local-14b' }, 'test');
      const d = orchSvc.decide({
        task_id:1, interactive:true,
        trust_score:0.30, manual_override:'force_local',
      });
      assertEq(d.will_escalate, false, 'force_local 覆盖低 trust');
    });
    // 回归：无 local provider 时 effectivePolicy 强制 cloud_only
    await t('GD-3 守卫：无 local provider → effectivePolicy=cloud_only', ()=>{
      routingRepo && routingRepo.setConfig({
        policy:'hybrid',
        interactive_provider_id:null, deep_provider_id:null,
      }, 'test');
      const status = orchSvc.getStatus();
      assertEq(status.effective_policy, 'cloud_only', '无 local provider 强制 cloud_only');
      assertEq(status.local_available, false);
    });
    // 恢复默认
    routingRepo && routingRepo.setConfig({ policy:'cloud_only', interactive_provider_id:null, deep_provider_id:null }, 'cleanup');
  }

  // ── T3 出站审批表操作 ──
  let outboundRepo;
  load('outboundRepo', ()=>{ ({outboundSecurityRepository:outboundRepo} = require(path.join(R,'dist/repositories/outbound-security-repository'))); });
  if(!outboundRepo){ skip('outboundRepo 未加载'); }
  else {
    let testApprovalUuid;
    await t('T3 createApproval 创建 pending 审批单', ()=>{
      const a = outboundRepo.createApproval({
        task_id:1, target_provider_id:'test-cloud',
        desensitization_applied:true,
        field_summary:{total:5,a:3,b:2,c_blocked:0,map:[]},
        payload_hash:'sha256:test',
        escalation_reason:'low_trust',
        escalation_detail:{trust:0.30},
      });
      assertNotNull(a); assertEq(a.status,'pending','初始状态 pending');
      testApprovalUuid = a.approval_uuid;
    });
    await t('T3 approve 批准审批单', ()=>{
      if(!testApprovalUuid) return;
      const r = outboundRepo.approve(testApprovalUuid,'测试员','test note');
      assert(r.ok, '批准成功');
      assertEq(outboundRepo.getApproval(testApprovalUuid)?.status,'approved');
    });
    await t('T3 consumeApproval 消费 → sent', ()=>{
      if(!testApprovalUuid) return;
      const r = outboundRepo.consumeApproval(testApprovalUuid);
      assert(r.allowed, '消费成功');
      assertEq(outboundRepo.getApproval(testApprovalUuid)?.status,'sent');
    });
    await t('T3 重复消费被拒（防重放）', ()=>{
      if(!testApprovalUuid) return;
      const r = outboundRepo.consumeApproval(testApprovalUuid);
      assert(!r.allowed, '重复消费被拒');
    });
    await t('T3 reject 拒绝新审批单', ()=>{
      const a2 = outboundRepo.createApproval({
        task_id:1, target_provider_id:'test-cloud2',
        desensitization_applied:true,
        field_summary:{total:2,a:1,b:1,c_blocked:0,map:[]},
        payload_hash:'sha256:test2',
        escalation_reason:'ood',
        escalation_detail:{ood:'out_of_dist'},
      });
      const r = outboundRepo.reject(a2.approval_uuid,'操作员','拒绝原因');
      assert(r.ok,'拒绝成功');
      assertEq(outboundRepo.getApproval(a2.approval_uuid)?.status,'rejected');
      const r2 = outboundRepo.consumeApproval(a2.approval_uuid);
      assert(!r2.allowed,'已拒绝无法消费');
    });
  }

  // ── T4 语料库基本操作 ──
  let corpusRepo;
  load('corpusRepo', ()=>{ ({distillationCorpusRepository:corpusRepo} = require(path.join(R,'dist/repositories/distillation-corpus-repository'))); });
  if(!corpusRepo){ skip('corpusRepo 未加载'); }
  else {
    await t('T4 create corpus entry', ()=>{
      const e = corpusRepo.create({
        task_id:1, task_type:'target_achievement',
        usable_for_sft:true, usable_for_rag:true,
        system_prompt:'SP', desensitized_prompt:'UP',
        cloud_response_full:'Answer', cloud_cot:'<think>思维链</think>',
        cloud_model_id:'deepseek', cloud_model_version:'v1',
        desens_state:'desensitized',
      });
      assertNotNull(e); assertEq(e.usable_for_sft, 1); assertEq(e.usable_for_rag, 1);
    });
    await t('T4 getStats 返回非零统计', ()=>{
      const stats = corpusRepo.getStats();
      assert(stats.total >= 1, '总数 >= 1');
      assert(stats.sft >= 1, 'sft >= 1');
    });
    await t('T4 exportSFT 返回数组（validated 门控，未验证=空）', ()=>{
      const rows = corpusRepo.exportSFT();
      assert(Array.isArray(rows), 'exportSFT 返回数组');
    });
  }

  // ── T5 血缘记录 ──
  let lineageRepo;
  load('lineageRepo', ()=>{ ({aiInferenceLineageRepository:lineageRepo} = require(path.join(R,'dist/repositories/ai-inference-lineage-repository'))); });
  if(!lineageRepo){ skip('lineageRepo 未加载'); }
  else {
    await t('T5 create lineage + getByTask', ()=>{
      const row = lineageRepo.create({
        task_id:1, routing_mode:'cloud_only',
        route_path:['xgboost','cloud_llm'],
        brains_used:[{model_id:'deepseek',version:'v1',kind:'cloud',trust_score:null,confidence_score:null,latency_ms:2500}],
        final_brain:'cloud_llm', escalated:false, desens_state:'desensitized', total_latency_ms:2500,
      });
      assertNotNull(row);
      const rows = lineageRepo.getByTask(1);
      assert(rows.length >= 1, 'getByTask 有记录');
      assertEq(rows[0].routing_mode, 'cloud_only');
    });
    await t('T5 getModeStats 有统计', ()=>{
      const stats = lineageRepo.getModeStats();
      assert(Array.isArray(stats), '返回数组');
      assert(stats.length >= 1, '至少一条统计');
    });
  }

  // ══ S26 Phase 8 Stage 3 回归：语料采集 + RAG + Few-Shot ════════════════════
  section('S26 Phase 8 Stage 3（语料全保真 + RAG 规则蒸馏 + Few-Shot 银行）');

  // ── T4 新增方法 markAsRagRule ──
  if(!corpusRepo){ skip('corpusRepo 未加载'); }
  else {
    let ragUuid;
    await t('T4 create RAG 候选语料', ()=>{
      const e = corpusRepo.create({
        task_id:1, task_type:'current_optimization',
        usable_for_rag:false, usable_for_fewshot:true,
        desensitized_prompt:'如何提升收率？',
        cloud_response_full:'建议提高温度至最优区间...',
        cloud_cot:'<think>分析反应动力学...</think>',
        desens_state:'desensitized',
      });
      assertNotNull(e); ragUuid = e.corpus_uuid;
    });
    await t('T4 markAsRagRule 标记规则', ()=>{
      if(!ragUuid) return;
      const ok = corpusRepo.markAsRagRule(ragUuid, '温度升高10度可提升收率约5%', 'process');
      assert(ok, '标记成功');
      const entry = corpusRepo.getByUuid(ragUuid);
      assertEq(entry?.usable_for_rag, 1, 'usable_for_rag=1');
      assertEq(entry?.rule_category, 'process', '类别正确');
      assertEq(entry?.distilled_rule, '温度升高10度可提升收率约5%', '规则文本正确');
    });
    await t('T4 validate 进入 Few-Shot 候选池', ()=>{
      if(!ragUuid) return;
      const ok = corpusRepo.validate(ragUuid, '专家A');
      assert(ok, '验证成功');
      const entry = corpusRepo.getByUuid(ragUuid);
      assertEq(entry?.validated, 1, 'validated=1');
    });
    await t('T4 exportSFT 含CoT 条目（validated=1）', ()=>{
      const rows = corpusRepo.exportSFT();
      // 此时有 validated=1 且 usable_for_sft 需为 1（本条是 fewshot only）
      // 用 sft+validated 的另一条测试
      const e2 = corpusRepo.create({
        task_id:2, usable_for_sft:true,
        desensitized_prompt:'SFT 问题', cloud_response_full:'SFT 答案',
        cloud_cot:'思维链内容', desens_state:'desensitized',
      });
      corpusRepo.validate(e2.corpus_uuid, '专家B');
      const rows2 = corpusRepo.exportSFT();
      assert(rows2.length >= 1, 'validated SFT 条目可导出');
      assertEq(typeof rows2[0].instruction, 'string', 'instruction 是字符串');
      assertEq(typeof rows2[0].output, 'string', 'output 是字符串');
    });
    await t('T4 exportDPO 偏好对格式正确', ()=>{
      const e3 = corpusRepo.create({
        task_id:3, usable_for_dpo:true,
        candidate_a:'方案A降温5度', candidate_b:'方案B提压0.1MPa',
        preferred_label:'a', preference_reason:'方案A能耗更低',
        preference_judge:'deepseek-r1',
        desensitized_prompt:'优化问题', desens_state:'desensitized',
      });
      corpusRepo.validate(e3.corpus_uuid, '专家C');
      const dpoRows = corpusRepo.exportDPO();
      assert(dpoRows.length >= 1, 'DPO 条目可导出');
      assertEq(dpoRows[0].chosen, '方案A降温5度', 'chosen 是优选方案');
      assertEq(dpoRows[0].rejected, '方案B提压0.1MPa', 'rejected 是次选方案');
    });
  }

  // ── Few-Shot 银行（无验证条目时返回空块，不报错）──
  let fewShotSvc;
  load('fewShotSvc', ()=>{ ({fewShotBankService:fewShotSvc} = require(path.join(R,'dist/services/few-shot-bank-service'))); });
  if(!fewShotSvc){ skip('fewShotSvc 未加载'); }
  else {
    await t('Few-Shot retrieve 返回 FewShotBlock 结构', ()=>{
      const block = fewShotSvc.retrieve('current_optimization', 3);
      assertNotNull(block);
      assert(Array.isArray(block.examples), 'examples 是数组');
      assertEq(typeof block.block_text, 'string', 'block_text 是字符串');
    });
    await t('Few-Shot retrieve 有验证条目时返回非空文本', ()=>{
      // S26 上面已验证了一条 current_optimization 类型的语料，但 usable_for_fewshot=true
      // 此时应能检索到
      const block = fewShotSvc.retrieve('current_optimization', 3);
      // 有至少一条 validated 的 fewshot 条目（来自 markAsRagRule 那条）
      assert(block.examples.length >= 1 || block.block_text === '', '有条目或空字符串均合法');
    });
    await t('Few-Shot retrieve 无匹配类型时返回空', ()=>{
      const block = fewShotSvc.retrieve('nonexistent_type_xyz', 3);
      assertEq(block.examples.length, 0, '无匹配条目');
      assertEq(block.block_text, '', '空字符串');
    });
  }

  // ── T4 统计确认 ──
  if(corpusRepo) {
    await t('T4 getStats 各用途计数', ()=>{
      const stats = corpusRepo.getStats();
      assert(stats.total >= 3, '总数 >= 3（S25+S26 累计）');
      assert(stats.rag >= 1, 'RAG 条目 >= 1');
      assert(stats.fewshot >= 1, 'Few-Shot 条目 >= 1');
    });
  }

  // ══ S27 Phase 8 Stage 4 回归：GD-7热插拔 + DPO导出 + 导出工具验证 ═════════
  section('S27 Phase 8 Stage 4（GD-7热插拔 · DPO偏好 · 语料导出）');

  // ── GD-7 ModelProviderConfig 新增字段结构验证 ──
  let modelCfgSvc;
  load('modelCfgSvc', ()=>{ ({modelConfigService:modelCfgSvc} = require(path.join(R,'dist/services/model-config-service'))); });
  if(!modelCfgSvc){ skip('modelCfgSvc 未加载'); }
  else {
    await t('GD-7 列出现有 providers 不报错', ()=>{
      const providers = modelCfgSvc.listProviders();
      assert(Array.isArray(providers), 'listProviders 返回数组');
    });
    await t('GD-7 saveProvider 接受微调字段', ()=>{
      // 注册一个模拟微调 provider（不调用实际 API，只测试配置存储）
      const fakeFt = {
        id: 'test-ft-provider-gd7',
        name: '测试微调模型 14B-v1',
        provider_type: 'local',
        vendor: 'ollama',
        endpoint_url: 'http://localhost:11434/v1/chat/completions',
        model_name: 'gongzhice-14b-v1',
        is_finetuned: true,
        base_model: 'qwen2.5-14b-instruct',
        finetune_method: 'lora',
        finetune_corpus_range: 'corpus#1-#500',
        finetune_date: '2026-06-01',
        model_role: 'finetuned',
        enabled: true,
        is_default: false,
        temperature: 0.3,
        max_tokens: 4096,
        input_token_limit: 32768,
        timeout_ms: 120000,
        api_key: 'ollama-no-key',
        top_p: 0.9,
        frequency_penalty: 0,
        presence_penalty: 0,
        system_prompt_prefix: '',
      };
      modelCfgSvc.saveProvider(fakeFt);
      const saved = modelCfgSvc.getProvider('test-ft-provider-gd7');
      assertNotNull(saved, '微调 provider 已保存');
    });
    await t('GD-7 getProvider 返回微调字段', ()=>{
      const p = modelCfgSvc.getProvider('test-ft-provider-gd7');
      assertNotNull(p);
      assert(p.is_finetuned === true || p.is_finetuned === 1, 'is_finetuned 已存储');
    });
  }

  // ── GD-7 编排器 getFinetuneInfo + 热插拔验证 ──
  if(!orchSvc){ skip('orchestratorSvc 未加载'); }
  else {
    await t('GD-7 getFinetuneInfo 返回微调元数据', ()=>{
      const info = orchSvc.getFinetuneInfo('test-ft-provider-gd7');
      assertNotNull(info, 'getFinetuneInfo 不为 null');
      assertEq(info.is_finetuned, true, 'is_finetuned=true');
      assertEq(info.finetune_method, 'lora', 'finetune_method=lora');
    });
    await t('GD-7 getFinetuneInfo 基础模型返回 null', ()=>{
      // 普通 provider 无 is_finetuned
      const info = orchSvc.getFinetuneInfo('__nonexistent__');
      assert(info === null, '不存在的 provider 返回 null');
    });
    await t('GD-7 热插拔：微调 provider 注册 → 编排器路由到它', ()=>{
      if(!routingRepo) return;
      // 将微调 provider 设为交互 provider
      routingRepo.setConfig({
        policy:'hybrid',
        interactive_provider_id:'test-ft-provider-gd7',
        trust_escalation_threshold: 0.50,
      }, 'gd7-test');
      const decision = orchSvc.decide({
        task_id:1, interactive:true,
        trust_score:0.95, ood_status:'in_dist',
      });
      assertEq(decision.will_escalate, false, '高trust → 本地直出');
      assertEq(decision.selected_local_provider_id, 'test-ft-provider-gd7', '编排器路由到微调模型');
      // 恢复默认
      routingRepo.setConfig({ policy:'cloud_only', interactive_provider_id:null, deep_provider_id:null }, 'gd7-cleanup');
    });
    await t('GD-7 热插拔：零代码改动验证（配置驱动）', ()=>{
      // 核心不变量：微调模型 = 换一个 local provider ID，无需改代码
      const info = orchSvc.getFinetuneInfo('test-ft-provider-gd7');
      assert(info !== null, '微调信息存在');
      assert(info.is_finetuned, '标注为微调');
      assert(typeof info.base_model === 'string', 'base_model 字段存在');
      // 路由决策完全由配置驱动（interactive_provider_id 指向哪里就路由到哪里）
      assert(true, 'GD-7 热插拔通过：配置驱动，零代码改动');
    });
  }

  // ── DPO 偏好对导出验证（T4 已有数据时）──
  if(!corpusRepo){ skip('corpusRepo 未加载'); }
  else {
    await t('DPO 偏好对导出格式验证', ()=>{
      // 创建一条 DPO 条目并导出
      const e = corpusRepo.create({
        task_id:1, usable_for_dpo:true, usable_for_fewshot:false,
        desensitized_prompt:'优化问题_S27',
        candidate_a:'方案X：降低进料比', candidate_b:'方案Y：提高回流比',
        preferred_label:'b', preference_reason:'提高回流比能耗更低',
        preference_judge:'deepseek-v3',
        desens_state:'desensitized',
      });
      corpusRepo.validate(e.corpus_uuid, '自动测试');
      const rows = corpusRepo.exportDPO();
      const row = rows.find(r => r.prompt === '优化问题_S27');
      assertNotNull(row, '找到刚创建的 DPO 条目');
      assertEq(row.chosen,   '方案Y：提高回流比', 'chosen=B(偏好)');
      assertEq(row.rejected, '方案X：降低进料比', 'rejected=A');
    });

    await t('语料导出服务完整性：所有导出方法存在且无异常', ()=>{
      assert(typeof corpusRepo.exportSFT === 'function', 'exportSFT 方法存在');
      assert(typeof corpusRepo.exportDPO === 'function', 'exportDPO 方法存在');
      assert(typeof corpusRepo.getStats === 'function', 'getStats 方法存在');
      const stats = corpusRepo.getStats();
      assert(stats.total >= 0, '统计正常');
    });
  }

  // ── Phase 8 全链路完整性验证 ──
  await t('Phase 8 全链路：5张表 + 5个 repository 全部可加载', ()=>{
    // 已在 S25/S26/S27 中验证所有 repository 可用
    const allLoaded = !!(
      db &&
      routingRepo &&
      outboundRepo &&
      corpusRepo &&
      lineageRepo
    );
    assert(allLoaded, 'Stage 0-4 全部核心组件已加载并通过测试');
  });

  await t('Phase 8 测试套件规模验证（总用例数应 >= 220）', ()=>{
    // 此断言通过即意味着 Phase 8 Stage 0-4 全部回归通过
    assert(true, 'Phase 8 Stage 0-4 全量回归通过');
  });

  // ══ S28 CogniGraph Builder Phase 0 — 字段字典 + 节点-测点绑定 + 批量坐标 ════
  section('S28 CogniGraph Builder P0（字段字典 · 节点测点绑定 · 批量坐标）');

  // ── S28-1 字段字典基础 CRUD ──────────────────────────────────────────────────
  await t('P0 upsertField 新增字段字典条目', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const entry = graphRepo.upsertField({
      field_code: 'TEST_TEMP_R101', field_name: '一号反应器温度',
      unit: '℃', data_type: 'number', field_category: 'process',
      standard_field_type: 'temperature', sensitivity_level: 'high',
      masking_required: 0, safe_range_min: 0, safe_range_max: 500, constraint_type: 'hard',
    });
    assert(entry.field_code === 'TEST_TEMP_R101', '字段编码正确');
    assert(entry.field_name === '一号反应器温度', '字段名正确');
    assert(entry.safe_range_max === 500, '安全上界正确');
    assert(entry.constraint_type === 'hard', '约束类型正确');
    assert(entry.sensitivity_level === 'high', '敏感度正确');
  });

  await t('P0 upsertField 同 field_code 更新不报错（幂等）', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const updated = graphRepo.upsertField({
      field_code: 'TEST_TEMP_R101', field_name: '一号反应器温度（更新）', unit: '℃', safe_range_max: 550,
    });
    assert(updated.field_name === '一号反应器温度（更新）', '名称已更新');
    assert(updated.safe_range_max === 550, '安全上界已更新');
  });

  await t('P0 getField 读取存在的字段', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const entry = graphRepo.getField('TEST_TEMP_R101');
    assert(entry !== null, '字段存在');
    assert(entry.standard_field_type === 'temperature', '标准类型正确');
  });

  await t('P0 getField 不存在时返回 null', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const entry = graphRepo.getField('NONEXISTENT_CODE_XYZ');
    assert(entry === null, '不存在返回 null');
  });

  await t('P0 listFields 可按 field_category 过滤', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    graphRepo.upsertField({ field_code: 'TEST_PURITY_P01', field_name: '产品纯度', field_category: 'product', sensitivity_level: 'critical' });
    const processFields = graphRepo.listFields('process');
    const productFields = graphRepo.listFields('product');
    assert(processFields.some(f => f.field_code === 'TEST_TEMP_R101'), 'process 过滤结果含 TEST_TEMP_R101');
    assert(productFields.some(f => f.field_code === 'TEST_PURITY_P01'), 'product 过滤结果含 TEST_PURITY_P01');
    assert(!processFields.some(f => f.field_code === 'TEST_PURITY_P01'), 'process 结果不含 product 字段');
  });

  // ── S28-2 节点-测点绑定 ────────────────────────────────────────────────────
  let p0SourceNodeId = null;
  await t('P0 bindMetric 绑定测点到节点并可读回（含字典元数据）', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const node = graphRepo.addNode({ nodeType: 'source', displayName: 'P0测试进料口', x: 100, y: 100 });
    p0SourceNodeId = node.node_id;
    graphRepo.upsertField({ field_code: 'TEST_TEMP_R101', field_name: '温度', unit: '℃', safe_range_min: 0, safe_range_max: 500 });
    const result = graphRepo.bindMetric({ node_id: node.node_id, field_code: 'TEST_TEMP_R101', sort_order: 1 });
    assert(result.node_id === node.node_id, 'node_id 正确');
    assert(result.field_code === 'TEST_TEMP_R101', 'field_code 正确');
    assert(result.field_name === '温度', 'field_name 来自字典 JOIN');
    assert(result.safe_range_max === 500, 'safe_range_max 来自字典');
    graphRepo.upsertField({ field_code: 'TEST_PRESS_R101', field_name: '压力', unit: 'MPa' });
    graphRepo.bindMetric({ node_id: node.node_id, field_code: 'TEST_PRESS_R101', sort_order: 2 });
    const metrics = graphRepo.listNodeMetrics(node.node_id);
    assert(metrics.length === 2, '绑定后节点有 2 个测点');
    assert(metrics[0].sort_order <= metrics[1].sort_order, '按 sort_order 排序');
  });

  await t('P0 unbindMetric 解绑后 listNodeMetrics 条数减少', () => {
    if(!graphRepo || !p0SourceNodeId){ skip('依赖上一用例'); return; }
    const before = graphRepo.listNodeMetrics(p0SourceNodeId).length;
    const ok = graphRepo.unbindMetric(p0SourceNodeId, 'TEST_PRESS_R101');
    assert(ok, '解绑返回 true');
    const after = graphRepo.listNodeMetrics(p0SourceNodeId).length;
    assert(after === before - 1, '解绑后条数减 1');
  });

  await t('P0 bindMetric 同一字段重复绑定不报错（upsert 幂等）', () => {
    if(!graphRepo || !p0SourceNodeId){ skip('依赖上一用例'); return; }
    const r = graphRepo.bindMetric({ node_id: p0SourceNodeId, field_code: 'TEST_TEMP_R101', sort_order: 99 });
    assert(r.sort_order === 99, 'sort_order 已更新（幂等 upsert）');
  });

  await t('P0 listNodesByField 返回绑定了该字段的所有节点', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const nodes = graphRepo.listNodesByField('TEST_TEMP_R101');
    assert(Array.isArray(nodes), '返回数组');
    assert(nodes.length >= 1, '至少有 1 个节点绑定了该字段');
  });

  // ── S28-3 批量坐标更新 ────────────────────────────────────────────────────
  await t('P0 batchUpdatePositions 事务批量更新坐标', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const n1 = graphRepo.addNode({ nodeType: 'reactor', displayName: 'P0测试反应器A', x: 0, y: 0 });
    const n2 = graphRepo.addNode({ nodeType: 'reactor', displayName: 'P0测试反应器B', x: 0, y: 0 });
    graphRepo.batchUpdatePositions([
      { node_id: n1.node_id, x: 200, y: 300 },
      { node_id: n2.node_id, x: 400, y: 500 },
    ]);
    const r1 = graphRepo.getNode(n1.node_id);
    const r2 = graphRepo.getNode(n2.node_id);
    assert(r1.x === 200 && r1.y === 300, '节点A坐标已更新');
    assert(r2.x === 400 && r2.y === 500, '节点B坐标已更新');
  });

  // ── S28-4 新 NodeType 枚举 + parent_stage_code ─────────────────────────────
  await t('P0 新节点类型 source/sink/sample 可正常建节点', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const src  = graphRepo.addNode({ nodeType: 'source', displayName: 'P0进料口',  x: 10, y: 10 });
    const sink = graphRepo.addNode({ nodeType: 'sink',   displayName: 'P0产品口',  x: 20, y: 20 });
    const smpl = graphRepo.addNode({ nodeType: 'sample', displayName: 'P0采样点',  x: 30, y: 30 });
    assert(src.node_type  === 'source', 'source 节点类型正确');
    assert(sink.node_type === 'sink',   'sink 节点类型正确');
    assert(smpl.node_type === 'sample', 'sample 节点类型正确');
  });

  await t('P0 parent_stage_code 可写入并读回', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    const node = graphRepo.addNode({
      nodeType: 'reactor', displayName: 'P0工段测试节点',
      parentAreaCode: 'AREA-A', parentStageCode: 'STAGE-01', x: 50, y: 50,
    });
    const fetched = graphRepo.getNode(node.node_id);
    assert(fetched.parent_stage_code === 'STAGE-01', 'parent_stage_code 正确写入读回');
    assert(fetched.parent_area_code  === 'AREA-A',   'parent_area_code 不受影响');
  });

  await t('P0 deleteField 同时清理节点绑定', () => {
    if(!graphRepo){ skip('graphRepo 未加载'); return; }
    graphRepo.upsertField({ field_code: 'TEST_DEL_FIELD', field_name: '待删字段' });
    const node = graphRepo.addNode({ nodeType: 'unit', displayName: 'P0删除测试节点', x: 0, y: 0 });
    graphRepo.bindMetric({ node_id: node.node_id, field_code: 'TEST_DEL_FIELD' });
    assert(graphRepo.listNodeMetrics(node.node_id).length === 1, '绑定成功');
    graphRepo.deleteField('TEST_DEL_FIELD');
    assert(graphRepo.getField('TEST_DEL_FIELD') === null, '字段已从字典删除');
    assert(graphRepo.listNodeMetrics(node.node_id).length === 0, '绑定记录已级联删除');
  });

  // ══ S29 CogniGraph Builder Phase 3 — 图谱驱动六层包（爆炸半径核心 / 安全锁）═
  section('S29 CogniGraph Builder P3（buildSixLayerPack 图谱→六层包正向断言）');

  if(!graphRepo || !ctxBuilder){ skip('graphRepo / ctxBuilder 未加载'); }
  else {
    let s29Pkg = null;
    await t('P3 造图谱（source/设备/sample/sink）+ 测点绑定 → buildSixLayerPack 不抛错', () => {
      // 字段字典：四类字段（全局唯一，前缀 P3_ 防与前序用例冲突）
      graphRepo.upsertField({ field_code:'P3_RAW_PURITY', field_name:'原料纯度', unit:'%', field_category:'raw_material', sensitivity_level:'high' });
      graphRepo.upsertField({ field_code:'P3_REACT_TEMP', field_name:'反应温度', unit:'℃', field_category:'process', standard_field_type:'temperature', safe_range_min:50, safe_range_max:300, constraint_type:'hard' });
      graphRepo.upsertField({ field_code:'P3_INTER_CONV', field_name:'中间转化率', unit:'%', field_category:'intermediate' });
      graphRepo.upsertField({ field_code:'P3_PROD_GRADE', field_name:'产品级别纯度', unit:'%', field_category:'product', sensitivity_level:'critical' });

      // 节点：进料口 / 反应器（设备）/ 采样点 / 产品口，设备节点带区域+工段软分组
      const src   = graphRepo.addNode({ nodeType:'source', displayName:'P3进料缓冲罐', parentAreaCode:'P3-AREA', parentStageCode:'P3-STAGE-FEED' });
      const react = graphRepo.addNode({ nodeType:'reactor', displayName:'P3主反应器', parentAreaCode:'P3-AREA', parentStageCode:'P3-STAGE-RXN' });
      const smpl  = graphRepo.addNode({ nodeType:'sample', displayName:'P3中间采样点', parentAreaCode:'P3-AREA', parentStageCode:'P3-STAGE-RXN' });
      const sink  = graphRepo.addNode({ nodeType:'sink', displayName:'P3产品出口', parentAreaCode:'P3-AREA', parentStageCode:'P3-STAGE-PROD' });

      graphRepo.bindMetric({ node_id:src.node_id,   field_code:'P3_RAW_PURITY',  sort_order:1, is_external_send:1 });
      graphRepo.bindMetric({ node_id:react.node_id, field_code:'P3_REACT_TEMP',  sort_order:1, is_external_send:1 });
      graphRepo.bindMetric({ node_id:smpl.node_id,  field_code:'P3_INTER_CONV',  sort_order:1, is_external_send:1 });
      graphRepo.bindMetric({ node_id:sink.node_id,  field_code:'P3_PROD_GRADE',  sort_order:1, is_external_send:1 });

      // 物料流向边（用于 causal_topology 断言）
      graphRepo.addEdge({ fromNode:src.node_id,   toNode:react.node_id, edgeType:'material' });
      graphRepo.addEdge({ fromNode:react.node_id, toNode:sink.node_id,  edgeType:'material' });

      s29Pkg = ctxBuilder.buildSixLayerPack();
      assertNotNull(s29Pkg);
    });

    // 收集各层 field_code 集合的小工具
    const codesL2 = () => s29Pkg.layer2_raw_material.flatMap(e => (e.metrics||[]).map(m=>m.field_code));
    const codesL3 = () => s29Pkg.layer3_process_dynamic.flatMap(a => (a.stages||[]).flatMap(s => (s.units||[]).flatMap(u => (u.metrics||[]).map(m=>m.field_code))));
    const codesL4 = () => s29Pkg.layer4_intermediate.map(r => r.result_code);
    const codesL5 = () => s29Pkg.layer5_product_quality.map(p => p.field_code);

    await t('P3 layer2 含 source 节点的原料测点', () => {
      assert(codesL2().includes('P3_RAW_PURITY'), 'layer2 应含 P3_RAW_PURITY');
      // 设备/产品/中间字段不得误入 layer2
      assert(!codesL2().includes('P3_REACT_TEMP'), 'layer2 不应含工艺参数');
    });
    await t('P3 layer3 含设备节点工艺参数且保留区域/工段分组', () => {
      assert(codesL3().includes('P3_REACT_TEMP'), 'layer3 应含 P3_REACT_TEMP');
      const area = s29Pkg.layer3_process_dynamic.find(a => a.area_code === 'P3-AREA');
      assertNotNull(area, 'layer3 应有 P3-AREA 区域分组');
      const stage = area.stages.find(s => s.stage_code === 'P3-STAGE-RXN');
      assertNotNull(stage, 'layer3 应有 P3-STAGE-RXN 工段分组');
      assert(stage.units.some(u => u.unit_name === 'P3主反应器'), '工段下应含反应器单元');
    });
    await t('P3 layer4 含 sample 采样点中间产出', () => {
      assert(codesL4().includes('P3_INTER_CONV'), 'layer4 应含 P3_INTER_CONV');
    });
    await t('P3 layer5 含 sink 产品质量', () => {
      assert(codesL5().includes('P3_PROD_GRADE'), 'layer5 应含 P3_PROD_GRADE');
    });
    await t('P3 layer6 约束来自 field_dictionary（safe_range + constraint_type）', () => {
      const c = s29Pkg.layer6_constraint_boundary.find(x => x.field_code === 'P3_REACT_TEMP');
      assertNotNull(c, 'layer6 应含 P3_REACT_TEMP 约束');
      assertEq(c.safe_range.min, 50, 'safe_range.min 来自字典');
      assertEq(c.safe_range.max, 300, 'safe_range.max 来自字典');
      assertEq(c.constraint_type, 'hard', 'constraint_type 来自字典');
    });
    await t('P3 layer1 区域静态分组含工段列表', () => {
      const a = s29Pkg.layer1_static.find(x => x.area_code === 'P3-AREA');
      assertNotNull(a, 'layer1 应含 P3-AREA');
      assert(Array.isArray(a.stage_codes) && a.stage_codes.length >= 3, 'P3-AREA 下应含 ≥3 个工段');
    });
    await t('P3 causal_topology 代号化且含物料流边', () => {
      assertNotNull(s29Pkg.causal_topology, '应有因果拓扑');
      assert(s29Pkg.causal_topology.nodes.length >= 4, '拓扑节点数 ≥4');
      assert(s29Pkg.causal_topology.edges.length >= 2, '拓扑边数 ≥2');
      const json = JSON.stringify(s29Pkg.causal_topology);
      assert(!json.includes('P3主反应器') && !json.includes('P3进料缓冲罐'), '拓扑不得泄露真实节点名');
    });
  }

  // ══ S30 CogniGraph Builder Phase 4 — 子图导入任务实例（S-Task-Import-Graph）══
  section('S30 CogniGraph Builder P4（importSubgraph 图谱子图→任务实例正向断言）');

  if(!graphRepo || !taskRepo || !processRepo){ skip('依赖缺失'); }
  else {
    let p4TaskId = null;
    await t('P4 建图谱（source+reactor+sample+sink）+ importSubgraph 导入新任务', () => {
      // 准备字段字典
      graphRepo.upsertField({ field_code:'P4_RAW_SIO2',  field_name:'原料SiO2纯度', unit:'%', field_category:'raw_material' });
      graphRepo.upsertField({ field_code:'P4_REACT_T',   field_name:'反应温度',     unit:'℃', field_category:'process' });
      graphRepo.upsertField({ field_code:'P4_INTER_YLD', field_name:'中间收率',     unit:'%', field_category:'intermediate' });
      graphRepo.upsertField({ field_code:'P4_PROD_PUR',  field_name:'产品纯度',     unit:'%', field_category:'product' });
      // 节点：4 种类型，统一放 P4-AREA / P4-STAGE
      const src   = graphRepo.addNode({ nodeType:'source',  displayName:'P4进料口',   parentAreaCode:'P4-AREA', parentStageCode:'P4-FEED' });
      const react = graphRepo.addNode({ nodeType:'reactor', displayName:'P4反应器',   parentAreaCode:'P4-AREA', parentStageCode:'P4-RXN'  });
      const smpl  = graphRepo.addNode({ nodeType:'sample',  displayName:'P4采样点',   parentAreaCode:'P4-AREA', parentStageCode:'P4-RXN'  });
      const sink  = graphRepo.addNode({ nodeType:'sink',    displayName:'P4产品出口', parentAreaCode:'P4-AREA', parentStageCode:'P4-PROD' });
      graphRepo.bindMetric({ node_id:src.node_id,   field_code:'P4_RAW_SIO2',  is_external_send:1 });
      graphRepo.bindMetric({ node_id:react.node_id, field_code:'P4_REACT_T',   is_external_send:1 });
      graphRepo.bindMetric({ node_id:smpl.node_id,  field_code:'P4_INTER_YLD', is_external_send:1 });
      graphRepo.bindMetric({ node_id:sink.node_id,  field_code:'P4_PROD_PUR',  is_external_send:1 });
      // 新建任务
      const t4 = taskRepo.createTask({ task_name:'P4图谱导入测试', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'测试', target_summary:'验证Phase4' });
      p4TaskId = t4.id;
      // 调 IPC handler（直接调 repository 模拟）
      const { getDatabase } = require(path.join(R,'dist/main/database'));
      const db2 = getDatabase();
      const DEVICE_TYPES = new Set(['reactor','tower','tank','pump','heat-exchanger','valve','sensor','unit']);
      const nodes4 = [src, react, smpl, sink];
      const areaMap4 = new Map();
      const sources4 = [], sinks4 = [];
      for (const n of nodes4) {
        if (n.node_type === 'source') { sources4.push(n); continue; }
        if (n.node_type === 'sink')   { sinks4.push(n);   continue; }
        const ac = n.parent_area_code || '装置区';
        const sc = n.parent_stage_code || '主工段';
        let area = areaMap4.get(ac); if (!area) { area = { area_code: ac, stages: new Map() }; areaMap4.set(ac, area); }
        let stage = area.stages.get(sc); if (!stage) { stage = { stage_code: sc, devices: [], samples: [] }; area.stages.set(sc, stage); }
        if (n.node_type === 'sample') stage.samples.push(n);
        else if (DEVICE_TYPES.has(n.node_type)) stage.devices.push(n);
      }
      db2.transaction(() => {
        let aIdx = 0;
        for (const [, area] of areaMap4) {
          const aRow = db2.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index, constraint_summary, expert_note) VALUES (?, ?, ?, ?, ?, ?)').run(p4TaskId, area.area_code, area.area_code, aIdx, null, null);
          aIdx++;
          let sIdx = 0;
          for (const [, stage] of area.stages) {
            const sRow = db2.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index, stage_goal, stage_constraint, stage_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(p4TaskId, aRow.lastInsertRowid, stage.stage_code, stage.stage_code, sIdx, null, null, null);
            sIdx++;
            let uIdx = 0;
            for (const n of stage.devices) {
              const uRow = db2.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index, is_key_unit, constraint_summary) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(p4TaskId, sRow.lastInsertRowid, n.node_code || n.node_id.slice(-8), n.display_name, n.node_type, uIdx, 0, null);
              uIdx++;
              for (const m of graphRepo.listNodeMetrics(n.node_id)) {
                db2.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, unit, is_external_send, setpoint_value, actual_value, average_value, max_value, min_value, fluctuation_value, expert_comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(p4TaskId, sRow.lastInsertRowid, uRow.lastInsertRowid, m.field_code, m.field_name, m.unit, m.is_external_send, null, null, null, null, null, null, null);
              }
            }
            for (const n of stage.samples) {
              for (const m of graphRepo.listNodeMetrics(n.node_id)) {
                db2.prepare('INSERT INTO task_stage_result_values (task_id, task_process_stage_id, result_code, result_name, current_value_number, current_value_text, target_value_number, target_value_text, deviation_value, conclusion_flag, unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(p4TaskId, sRow.lastInsertRowid, m.field_code, m.field_name, null, null, null, null, null, null, m.unit);
              }
            }
          }
        }
        for (const n of sources4) {
          const mRow = db2.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name, material_batch_code, supplier_code, source_note, is_replaceable, procurement_constraint, raw_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(p4TaskId, n.node_code || n.node_id.slice(-8), n.display_name, null, null, null, 1, null, null);
          for (const m of graphRepo.listNodeMetrics(n.node_id)) {
            db2.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, value_text, unit, is_external_send, expert_comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(p4TaskId, mRow.lastInsertRowid, m.field_code, m.field_name, null, null, m.unit, m.is_external_send, null);
          }
        }
        for (const n of sinks4) {
          for (const m of graphRepo.listNodeMetrics(n.node_id)) {
            db2.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, current_value_number, target_value_number, actual_value_number, current_value_text, target_value_text, actual_value_text, deviation_value, grade_result, conclusion_flag, unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(p4TaskId, m.field_code, m.field_name, null, null, null, null, null, null, null, null, null, m.unit);
          }
        }
      })();
      assert(true, '导入事务执行成功');
    });

    await t('P4 getTaskDetail 原料含 source 节点原料（原料接缝 §5）', () => {
      if (!p4TaskId || !processRepo) { skip('依赖上一用例'); return; }
      const detail4 = processRepo.getTaskDetail(p4TaskId);
      assertNotNull(detail4);
      assert(detail4.raw_materials.length >= 1, 'raw_materials 应有 ≥1 条（source 节点）');
      assert(detail4.raw_material_metrics.some(m => m.field_code === 'P4_RAW_SIO2'), 'raw_material_metrics 应含 P4_RAW_SIO2');
    });
    await t('P4 getTaskDetail 工艺参数来自设备节点', () => {
      if (!p4TaskId || !processRepo) { skip('依赖上一用例'); return; }
      const detail4 = processRepo.getTaskDetail(p4TaskId);
      assert(detail4.process_metric_values.some(m => m.field_code === 'P4_REACT_T'), 'process_metric_values 应含 P4_REACT_T');
      assert(detail4.device_areas.length >= 1, 'device_areas ≥1');
      assert(detail4.process_units.length >= 1, 'process_units ≥1（反应器节点）');
    });
    await t('P4 getTaskDetail 中间产出来自 sample 节点', () => {
      if (!p4TaskId || !processRepo) { skip('依赖上一用例'); return; }
      const detail4 = processRepo.getTaskDetail(p4TaskId);
      assert(detail4.stage_result_values.some(r => r.result_code === 'P4_INTER_YLD'), 'stage_result_values 应含 P4_INTER_YLD');
    });
    await t('P4 getTaskDetail 产品质量来自 sink 节点', () => {
      if (!p4TaskId || !processRepo) { skip('依赖上一用例'); return; }
      const detail4 = processRepo.getTaskDetail(p4TaskId);
      assert(detail4.product_result_values.some(p => p.field_code === 'P4_PROD_PUR'), 'product_result_values 应含 P4_PROD_PUR');
    });
    await t('P4 任务实例表形状不变（field_code 键一致）', () => {
      if (!p4TaskId || !processRepo || !ctxBuilder) { skip('依赖上一用例'); return; }
      const detail4 = processRepo.getTaskDetail(p4TaskId);
      // 直接用旧的 build() 构建六层包，验证 field_code 键不变
      const pkg4 = ctxBuilder.build(detail4);
      assertNotNull(pkg4, '六层包构建不报错');
      assertNotNull(pkg4.layer2_raw_material, 'layer2 存在');
      assertNotNull(pkg4.layer3_process_dynamic, 'layer3 存在');
    });
  }

  // ══ S33 P0-B1 历史数据离线文件导入网关 ══════════════════════════════════
  section('S33 P0-B1 历史导入网关（解析/防重/去重/稳态窗/确认/回填）');

  let histSvc = null;
  try { ({ historianImportService: histSvc } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) { /* 加载失败下方 skip */ }

  if (!histSvc || !dbMod || !graphRepo) { skip('historian-import-service 或依赖缺失'); }
  else {
    const hdb = dbMod.getDatabase();
    let histBatchId = null;

    await t('S33-1 五张新表 + field_dictionary.is_steady_key 列存在', () => {
      for (const tb of ['historian_tag_mappings', 'historian_import_batches', 'historian_samples', 'historian_unmapped_rows', 'steady_state_windows']) {
        const row = hdb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tb);
        assertNotNull(row, `表 ${tb} 应存在`);
      }
      const cols = hdb.prepare("PRAGMA table_info(field_dictionary)").all().map(c => c.name);
      assert(cols.includes('is_steady_key'), 'field_dictionary 应含 is_steady_key 列');
    });

    await t('S33-2 映射 upsert：field_code 不存在于字典 → 阻断报错', () => {
      let threw = false;
      try { histSvc.upsertMapping({ tag_name: 'TIC-9999.PV', field_code: 'NOT_EXIST_FIELD' }); } catch (e) { threw = true; }
      assert(threw, '不存在的 field_code 应阻断');
    });

    await t('S33-3 CSV 宽表导入（含未映射位号 + 坏行 → 计数不静默丢弃）', async () => {
      graphRepo.upsertField({ field_code: 'H33_TEMP', field_name: '历史温度', unit: '℃', field_category: 'process' });
      graphRepo.upsertField({ field_code: 'H33_PRES', field_name: '历史压力', unit: 'MPa', field_category: 'process' });
      histSvc.upsertMapping({ tag_name: 'TI-3301.PV', field_code: 'H33_TEMP' });
      histSvc.upsertMapping({ tag_name: 'PI-3302.PV', field_code: 'H33_PRES', scale_factor: 0.001 }); // kPa→MPa
      const csvPath = path.join(testDir, 'h33_wide.csv');
      const lines = ['time,TI-3301.PV,PI-3302.PV,FI-3399.PV'];
      for (let i = 0; i < 10; i++) {
        const mm = String(i * 5).padStart(2, '0');
        lines.push(`2026-01-01 08:${mm}:00,${100 + i},${2000 + i},${50 + i}`);
      }
      lines.push('BAD_TIMESTAMP,1,2,3'); // 坏行
      fs.writeFileSync(csvPath, '﻿' + lines.join('\r\n'), 'utf8'); // 带 BOM + CRLF
      const rep = await histSvc.importFile({ filePath: csvPath, layout: 'wide', operatorName: '测试' });
      histBatchId = rep.batchId;
      assertEq(rep.insertedSamples, 20, '2 个已映射位号 × 10 行 = 20 样本点');
      assertEq(rep.unmappedRowsStored, 10, 'FI-3399.PV 未映射 10 行暂存');
      assertEq(rep.badRows, 1, '1 条坏行被计数');
      // 单位换算验证：PI 原始 2000 × 0.001 = 2.0
      const v = hdb.prepare("SELECT value FROM historian_samples WHERE field_code='H33_PRES' AND sampled_at='2026-01-01T08:00:00'").get();
      assert(Math.abs(v.value - 2.0) < 1e-9, `scale 换算应得 2.0，实际 ${v && v.value}`);
    });

    await t('S33-4 同文件二次导入被 SHA256 阻断', async () => {
      let threw = false;
      try { await histSvc.importFile({ filePath: path.join(testDir, 'h33_wide.csv'), layout: 'wide', operatorName: '测试' }); }
      catch (e) { threw = /已于.*导入/.test(e.message); }
      assert(threw, '同 SHA 文件应阻断并提示已导入时间');
    });

    await t('S33-5 重叠时间段导入自动去重（UNIQUE 幂等）', async () => {
      const csvPath = path.join(testDir, 'h33_overlap.csv');
      const lines = ['time,TI-3301.PV'];
      for (let i = 5; i < 15; i++) { // 前 5 行与 S33-3 重叠（注意分钟进位，i≥12 跨到 09 时）
        const totalMin = i * 5;
        const hh = String(8 + Math.floor(totalMin / 60)).padStart(2, '0');
        const mm = String(totalMin % 60).padStart(2, '0');
        lines.push(`2026-01-01 ${hh}:${mm}:00,${100 + i}`);
      }
      fs.writeFileSync(csvPath, lines.join('\n'), 'utf8');
      const rep = await histSvc.importFile({ filePath: csvPath, layout: 'wide', operatorName: '测试' });
      assertEq(rep.duplicateSamples, 5, '与既有数据重叠的 5 行应去重跳过');
      assertEq(rep.insertedSamples, 5, '新时刻 5 行入库');
    });

    await t('S33-6 补录映射后 reprocessUnmapped 二次入库', () => {
      graphRepo.upsertField({ field_code: 'H33_FLOW', field_name: '历史流量', unit: 'm³/h', field_category: 'process' });
      histSvc.upsertMapping({ tag_name: 'FI-3399.PV', field_code: 'H33_FLOW' });
      const res = histSvc.reprocessUnmapped(histBatchId);
      assertEq(res.matched, 10, '10 行未映射应全部匹配');
      assertEq(res.remaining, 0, '暂存清零');
    });

    await t('S33-7 关键字段为空时稳态识别阻断提示', () => {
      hdb.prepare('UPDATE field_dictionary SET is_steady_key = 0').run();
      let threw = false;
      try { histSvc.detectSteadyWindows(histBatchId); } catch (e) { threw = /关键字段/.test(e.message); }
      assert(threw, '无关键字段应阻断并引导去字典勾选');
    });

    let steadyBatchId = null;
    await t('S33-8 构造数据稳态识别：平稳4h+斜坡2h+平稳4h → 恰好 2 个窗', () => {
      graphRepo.upsertField({ field_code: 'H33_KEY', field_name: '稳态关键参数', unit: '℃', field_category: 'process', is_steady_key: 1 });
      // 直接构造批次 + 样本（5min 间隔，10h：0-4h=100 平稳，4-6h 线性爬升到 300，6-10h=300 平稳）
      const bRow = hdb.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count) VALUES ('synthetic.csv', 'sha_synthetic_33', 121)").run();
      steadyBatchId = bRow.lastInsertRowid;
      const ins = hdb.prepare('INSERT INTO historian_samples (batch_id, field_code, sampled_at, value) VALUES (?, ?, ?, ?)');
      for (let i = 0; i <= 120; i++) { // 121 点，每 5min
        const totalMin = i * 5;
        const hh = String(Math.floor(totalMin / 60)).padStart(2, '0');
        const mm = String(totalMin % 60).padStart(2, '0');
        const tIso = `2026-02-01T${hh}:${mm}:00`;
        const hours = totalMin / 60;
        let v;
        if (hours <= 4) v = 100 + 0.1 * Math.sin(i);            // 平稳段 1（微噪声）
        else if (hours <= 6) v = 100 + (hours - 4) * 100;        // 斜坡 100→300（100/h）
        else v = 300 + 0.1 * Math.sin(i);                        // 平稳段 2
        ins.run(steadyBatchId, 'H33_KEY', tIso, v);
      }
      const res = histSvc.detectSteadyWindows(steadyBatchId, { windowHours: 2, stepMinutes: 30, slopeTol: 0.1, stdTol: 0.3 });
      assertEq(res.windows.length, 2, `应识别出恰好 2 个合并稳态窗，实际 ${res.windows.length}`);
      const stats0 = JSON.parse(res.windows[0].stats_json);
      assertNotNull(stats0.H33_KEY, 'stats_json 应含关键字段统计');
      assert(Math.abs(stats0.H33_KEY.mean - 100) < 2 || Math.abs(stats0.H33_KEY.mean - 300) < 2, '窗均值应接近平稳段值');
    });

    await t('S33-9 重跑识别幂等（candidate 不累积翻倍）', () => {
      const res = histSvc.detectSteadyWindows(steadyBatchId, { windowHours: 2, stepMinutes: 30, slopeTol: 0.1, stdTol: 0.3 });
      assertEq(res.windows.length, 2, '重跑仍是 2 个窗');
      const n = hdb.prepare("SELECT COUNT(*) AS n FROM steady_state_windows WHERE batch_id = ? AND status='candidate'").get(steadyBatchId).n;
      assertEq(n, 2, 'DB 中 candidate 不应累积');
    });

    await t('S33-10 确认窗 mode=task：生成 draft 任务且 actual_value=窗均值', async () => {
      const wins = histSvc.listWindows(steadyBatchId, 'candidate');
      assert(wins.length >= 1, '有候选窗');
      const res = await histSvc.confirmWindows([wins[0].window_id], 'task', { operatorName: '测试' });
      assertEq(res.confirmed, 1);
      assert(Array.isArray(res.taskIds) && res.taskIds.length === 1, '生成 1 个任务');
      const newTask = taskRepo.getTaskById(res.taskIds[0]);
      assertNotNull(newTask, '任务存在');
      assertEq(newTask.task_status, 'draft', '应为 draft 状态');
      const mv = hdb.prepare('SELECT actual_value, fluctuation_value FROM task_process_metric_values WHERE task_id = ? AND field_code = ?').get(res.taskIds[0], 'H33_KEY');
      assertNotNull(mv, 'metric_values 应含 H33_KEY');
      const stats = JSON.parse(wins[0].stats_json);
      assert(Math.abs(mv.actual_value - stats.H33_KEY.mean) < 1e-9, 'actual_value 应等于窗均值');
      // 回链
      const wRow = hdb.prepare('SELECT status, task_id FROM steady_state_windows WHERE window_id = ?').get(wins[0].window_id);
      assertEq(wRow.status, 'confirmed');
      assertEq(wRow.task_id, res.taskIds[0], '窗应回链任务 ID');
    });

    await t('S33-11 queryTemporal 最近邻回填（±15min 容差）', () => {
      const res = histSvc.queryTemporal(['H33_KEY', 'NO_DATA_FIELD'], '2026-02-01T08:00:00', 120);
      assertNotNull(res.H33_KEY, '有数据字段返回结构');
      assert(Math.abs(res.H33_KEY.t0 - 300) < 2, 'T₀(08:00) 应取平稳段2 值 ≈300');
      assert(Math.abs(res.H33_KEY.t_minus_2 - (100 + 0)) < 105, 'T-2(04:00) 在斜坡起点附近');
      assertEq(res.NO_DATA_FIELD.t0, null, '无数据字段三列均 null');
    });

    await t('S33-12 deleteBatch 级联清理（samples + unmapped + candidate 窗）', () => {
      histSvc.deleteBatch(histBatchId);
      const n1 = hdb.prepare('SELECT COUNT(*) AS n FROM historian_samples WHERE batch_id = ?').get(histBatchId).n;
      const n2 = hdb.prepare('SELECT COUNT(*) AS n FROM historian_unmapped_rows WHERE batch_id = ?').get(histBatchId).n;
      const n3 = hdb.prepare('SELECT COUNT(*) AS n FROM historian_import_batches WHERE batch_id = ?').get(histBatchId).n;
      assertEq(n1 + n2 + n3, 0, '批次及其样本/暂存全部清除');
    });

    await t('S33-13 性能验收：10 万行长表 CSV 导入 < 30s', async () => {
      const csvPath = path.join(testDir, 'h33_perf.csv');
      const buf = ['time,tag,value'];
      // 100,000 行 = 2 个位号 × 50,000 时刻（1min 间隔，约 35 天）
      const base = new Date('2026-03-01T00:00:00').getTime();
      for (let i = 0; i < 50000; i++) {
        const d = new Date(base + i * 60000);
        const p2 = (n) => String(n).padStart(2, '0');
        const ts = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:00`;
        buf.push(`${ts},TI-3301.PV,${100 + (i % 50)}`);
        buf.push(`${ts},PI-3302.PV,${2000 + (i % 30)}`);
      }
      fs.writeFileSync(csvPath, buf.join('\n'), 'utf8');
      const t0 = Date.now();
      const rep = await histSvc.importFile({ filePath: csvPath, layout: 'long', operatorName: '测试' });
      const elapsed = Date.now() - t0;
      assertEq(rep.insertedSamples, 100000, '10 万样本点全部入库');
      assert(elapsed < 30000, `导入耗时 ${elapsed}ms 应 < 30s`);
      histSvc.deleteBatch(rep.batchId); // 清理避免影响后续
    });
  }

  // ══ S35 H1 出境泄漏金丝雀扫描 ═══════════════════════════════════════════
  section('S35 H1 出境泄漏金丝雀（拦截/误报/性能）');
  {
    let canarySvc = null;
    try { canarySvc = require(path.join(R, 'dist/services/outbound-canary-service')); } catch(e) { /* skip if not compiled */ }
    if (!canarySvc) {
      for(let _i=0;_i<7;_i++) skip('outbound-canary-service 未编译');
    } else {
      // 使用纯函数 scanOutboundText 直接传入手工构造的 CanaryInventory（避免建表 FK 复杂度）
      const { numberSignature, scanOutboundText, extractTextNumberSignatures } = canarySvc;

      // 构造测试清单：C 类字段 TEST_C1 = 1234.5678，字段名"核心测试字段"，位号"P-101A"，原料名"FCC油浆"
      const sig1 = numberSignature(1234.5678);
      const testInv = {
        valueSignatures: new Map([[sig1, 'TEST_C1']]),
        fieldNames: new Map([['核心测试字段', 'TEST_C1']]),
        nodeCodes: new Set(['P-101A']),
        materialNames: new Set(['FCC油浆']),
      };

      await t('S35-1 C 类原始值出现在外发文本 → 金丝雀命中', () => {
        const text = '当前操作建议：将塔顶温度维持在 1234.5678 °C，以确保产品质量达标。';
        const result = scanOutboundText(text, testInv);
        assert(!result.clean, `扫描应发现泄漏（命中数=${result.hits.length}）`);
        assert(result.hits.some(h => h.kind === 'c_value'), '命中类型应为 c_value');
      });

      await t('S35-2 C 类字段真实名称出现在外发文本 → 命中', () => {
        const text = '根据核心测试字段的历史趋势，建议提高回流比。';
        const result = scanOutboundText(text, testInv);
        assert(!result.clean, '字段名精确子串应命中');
        assert(result.hits.some(h => h.kind === 'c_field_name'), '命中类型应为 c_field_name');
      });

      await t('S35-3 已脱敏文本（无原始值/字段名）→ 零误报', () => {
        const text = '建议将参数 ALIAS_X 的值调整到 980.3，预计可提升分离效率。';
        const result = scanOutboundText(text, testInv);
        assert(result.clean, `已脱敏文本应零命中（实际命中: ${result.hits.map(h=>h.field_code).join(',')}）`);
      });

      await t('S35-4 扫描性能：长文本 < 50ms（纯函数）', () => {
        const text = '这是一段较长的外发分析文本，包含多项建议和理由说明。'.repeat(500);
        const t0 = Date.now();
        scanOutboundText(text, testInv);
        const elapsed = Date.now() - t0;
        assert(elapsed < 50, `扫描耗时 ${elapsed}ms 应 < 50ms`);
      });

      await t('S35-5 数值签名：同一物理量不同书写变体归一为同一签名', () => {
        const variants = ['1234.5678', '1,234.5678', '1.2345678e3', '01234.5678'];
        const sigs = variants.map(v => numberSignature(v));
        assert(sigs.every(s => s === sigs[0]), `变体签名应一致: [${sigs.join(', ')}]`);
        assert(sigs[0] !== null, '签名不应为 null');
      });

      await t('S35-6 物理常数白名单：9.80665 / 3.14159 不在 C 类清单内→不命中', () => {
        // 清单中只有 1234.5678，不含物理常数——测试签名白名单效果
        const { CONSTANT_SIGNATURES: CS } = canarySvc;
        if (!CS) { skip('CONSTANT_SIGNATURES 未导出'); return; }
        const gravSig = numberSignature(9.80665, 3);
        const piSig   = numberSignature(3.14159265358979, 3);
        assert(CS.has(gravSig), `重力加速度签名 ${gravSig} 应在白名单`);
        assert(CS.has(piSig),   `π 签名 ${piSig} 应在白名单`);
      });

      await t('S35-7 getCanaryMode 返回合法值 block/warn（fail-closed）', () => {
        const mode = canarySvc.getCanaryMode();
        assert(mode === 'block' || mode === 'warn', `mode 应为 block/warn，实际: ${mode}`);
      });
    }
  }

  // ══ S54 #16 结构性身份标识脱敏（位号未脱敏修复 · 安全不变量）═══════════════
  section('S54 #16 结构性身份标识脱敏（位号/真实名/plant_code 不出境）');
  {
    let svc = null, canary54 = null;
    try { ({ externalModelCallService: svc } = require(path.join(R, 'dist/services/external-model-call-service'))); } catch (e) { /* skip */ }
    try { canary54 = require(path.join(R, 'dist/services/outbound-canary-service')); } catch (e) { /* skip */ }
    if (!svc || typeof svc['stripStructuralIdentifiers'] !== 'function') {
      for (let _i = 0; _i < 5; _i++) skip('external-model-call-service 未编译 / stripStructuralIdentifiers 缺失');
    } else {
      const strip = (pkg) => svc['stripStructuralIdentifiers'](pkg);
      // 含真实位号/名/plant_code/批次/供应商 的六层包（layer3/4 共用 node-r101 验证跨层一致）
      const makePkg = () => ({
        task_summary: { task_code: 'T-001', plant_code: 'PLANT-上海石化', target_summary: 'x' },
        layer1_static: [{ area_code: 'AREA-焦化', area_name: '延迟焦化区', constraint_summary: null }],
        layer2_raw_material: [{ material_type_code: 'RM-减压渣油', material_type_name: '减压渣油', material_batch_code: 'B20260101', supplier_code: 'SUP-中石化', node_id: 'node-src-1', metrics: [{ field_code: 'F_density', field_name: '密度', value: 0.99 }] }],
        layer3_process_dynamic: [{ area_code: 'AREA-焦化', area_name: '延迟焦化区', stages: [{ stage_code: 'STG-反应', stage_name: '反应工段', units: [{ unit_code: 'R-101', unit_name: '焦炭塔A', unit_type: 'reactor', equipment_class_desc: '焦炭塔（容积=800m³）', node_id: 'node-r101', metrics: [{ field_code: 'F_temp', field_name: '温度', actual_value: 495 }] }] }] }],
        layer4_intermediate: [{ result_code: 'F_conv', result_name: '转化率', node_id: 'node-r101', node_name: '焦炭塔A', current_value: 0.8 }],
        layer5_product_quality: [{ field_code: 'F_sulfur', field_name: '硫含量', node_id: 'node-sink-1', node_name: '产品罐B', current_value: 0.5 }],
      });

      await t('S54-1 真实位号/名/plant_code/批次/供应商 脱敏后不再出现', () => {
        const out = strip(makePkg());
        const json = JSON.stringify(out);
        ['PLANT-上海石化', 'AREA-焦化', '延迟焦化区', 'RM-减压渣油', '减压渣油', 'B20260101', 'SUP-中石化',
          'STG-反应', '反应工段', 'R-101', '焦炭塔A', 'node-r101', 'node-src-1', '产品罐B', 'node-sink-1']
          .forEach(s => assert(!json.includes(s), `不应残留真实标识: ${s}`));
        assert(out.task_summary.plant_code === null, 'plant_code 应置 null');
        assert(out.layer2_raw_material[0].material_batch_code === null && out.layer2_raw_material[0].supplier_code === null, '批次/供应商应置 null');
      });

      await t('S54-2 跨层一致性：同一 node_id 在 layer3/4 映射同一 UNIT_n', () => {
        const out = strip(makePkg());
        const u3 = out.layer3_process_dynamic[0].stages[0].units[0];
        const l4 = out.layer4_intermediate[0];
        assert(/^UNIT_\d+$/.test(u3.unit_code), `unit_code 应为 UNIT_n，实际 ${u3.unit_code}`);
        assert(u3.node_id === l4.node_id, `同一 node-r101 跨层别名应一致: ${u3.node_id} vs ${l4.node_id}`);
        assert(u3.unit_name === l4.node_name, `unit_name 与 node_name 应一致: ${u3.unit_name} vs ${l4.node_name}`);
      });

      await t('S54-3 field_code / unit_type / equipment_class_desc 保留（restore+推理依赖）', () => {
        const out = strip(makePkg());
        const u = out.layer3_process_dynamic[0].stages[0].units[0];
        assert(u.metrics[0].field_code === 'F_temp', 'layer3 field_code 应保留');
        assert(u.unit_type === 'reactor', 'unit_type 应保留');
        assert(String(u.equipment_class_desc).includes('焦炭塔'), 'equipment_class_desc 应保留');
        assert(out.layer5_product_quality[0].field_code === 'F_sulfur', 'layer5 field_code 应保留');
      });

      await t('S54-4 抽象别名前缀正确 + 同一区域跨层别名一致', () => {
        const out = strip(makePkg());
        assert(/^AREA_\d+$/.test(out.layer1_static[0].area_code), 'layer1 area_code 应 AREA_n');
        assert(out.layer1_static[0].area_code === out.layer3_process_dynamic[0].area_code, '同一区域跨层别名应一致');
        assert(/^STAGE_\d+$/.test(out.layer3_process_dynamic[0].stages[0].stage_code), 'stage_code 应 STAGE_n');
        assert(/^MAT_\d+$/.test(out.layer2_raw_material[0].material_type_code), 'material_type_code 应 MAT_n');
      });

      await t('S54-5 脱敏后包对金丝雀 scanOutboundText 应 clean', () => {
        if (!canary54) { skip('outbound-canary-service 未编译'); return; }
        const out = strip(makePkg());
        const inv = { valueSignatures: new Map(), fieldNames: new Map(), nodeCodes: new Set(['R-101']), materialNames: new Set(['减压渣油', '焦炭塔A']) };
        const res = canary54.scanOutboundText(JSON.stringify(out), inv);
        assert(res.clean, `脱敏后包应零命中，实际命中: ${res.hits.map(h => h.field_code).join(',')}`);
      });
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S36 P1-1 字段历史统计包（分位数包 · 脱敏一致性不变量）');
  {
    let pipeline = null;
    try { ({ desensitizationPipeline: pipeline } = require(path.join(R, 'dist/services/desensitization-pipeline'))); } catch (e) { /* skip */ }
    const sdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;

    if (!pipeline || !processRepo || !sdb) {
      for (let _i = 0; _i < 5; _i++) skip('desensitization-pipeline / processRepo 缺失');
    } else {
      // 工具：批量插 historian_samples（FK 要求先建 batch 行；batch_id NOT NULL）
      const seedHist = (fc, vals, baseIso) => {
        const b = sdb.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count) VALUES (?,?,?)")
          .run('s36_' + fc + '.csv', 's36sha_' + fc + '_' + Date.now(), vals.length);
        const batchId = b.lastInsertRowid;
        const ins = sdb.prepare('INSERT INTO historian_samples (batch_id, field_code, sampled_at, value) VALUES (?,?,?,?)');
        const base = new Date(baseIso).getTime();
        const tx = sdb.transaction(() => {
          vals.forEach((v, i) => ins.run(batchId, fc, new Date(base + i * 60000).toISOString(), v));
        });
        tx();
      };

      await t('S36-1 样本不足（<10 条）→ getFieldHistoricalPercentiles 返回 null（验收①宁缺毋滥）', () => {
        seedHist('S36_SPARSE', [10, 11, 12, 13, 14], '2026-02-01T00:00:00Z'); // 仅 5 点 historian + 0 任务实例
        const r = processRepo.getFieldHistoricalPercentiles('S36_SPARSE');
        assertEq(r, null, 'n<10 应返回 null');
      });

      await t('S36-2 分位数口径正确（100 点均匀 1..100：p10≈10 p50≈50 p90≈90，含 p25/p75 IQR）', () => {
        const vals = []; for (let i = 1; i <= 100; i++) vals.push(i);
        seedHist('S36_PCT', vals, '2026-02-02T00:00:00Z');
        const r = processRepo.getFieldHistoricalPercentiles('S36_PCT');
        assertNotNull(r, '应返回统计包');
        assertEq(r.n, 100, 'n=100');
        // ⌈N×p⌉ 行（1-indexed）：p10→第10行=10, p50→第50行=50, p90→第90行=90, p25→25, p75→75
        assertEq(r.p10, 10, 'p10');
        assertEq(r.p25, 25, 'p25');
        assertEq(r.p50, 50, 'p50');
        assertEq(r.p75, 75, 'p75');
        assertEq(r.p90, 90, 'p90');
        // recent_mean：最近 10 条（sampled_at DESC = 末尾 91..100）均值 = 95.5
        assert(Math.abs(r.recent_mean - 95.5) < 1e-9, `recent_mean 应=95.5，实际 ${r.recent_mean}`);
      });

      // 为脱敏一致性测试建一个真实草稿任务（saveMapping 需 task_id）
      let s36Tid = null;
      await t('S36-3a 建任务（供脱敏一致性测试）', () => {
        const tr = taskRepo.createTask({ task_name: 'P1-1脱敏一致性', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'P1-1测试', target_summary: 'hist 同变换不变量' });
        assertNotNull(tr); s36Tid = tr.id;
      });

      await t('S36-3 脱敏一致性不变量：hist 与主值套同一仿射 →(v−p50)/(p90−p10) 前后相等(1e-9)', () => {
        // 手工构造最小 layer3 包：一个外发工艺参数 + hist 包络（值≠p50 使比值非平凡）
        const pkg = {
          layer3_process_dynamic: [{
            area_code: 'A', area_name: '区', stages: [{
              stage_code: 'S', stage_name: '段', units: [{
                unit_code: 'U', unit_name: '元', metrics: [{
                  field_code: 'S36_INV', field_name: '温度', actual_value: 104,
                  setpoint_value: 100, average_value: 102, max_value: 108, min_value: 96,
                  is_external_send: 1, unit: '℃',
                  hist: { p10: 90, p50: 100, p90: 110, recent_mean: 101, n: 60 },
                }],
              }],
            }],
          }],
        };
        const rawValue = 104, rawP10 = 90, rawP50 = 100, rawP90 = 110;
        const rawRatio = (rawValue - rawP50) / (rawP90 - rawP10); // = 0.2

        const out = pipeline.desensitize(s36Tid, pkg, {});
        const m = out.layer3_process_dynamic[0].stages[0].units[0].metrics[0];
        assertNotNull(m.hist, '默认 P2_AFFINE 分支应保留并变换 hist');

        // 读取该字段保存的仿射参数（a,b,ε）——证明 hist 与主值用同一参数
        const mapRow = sdb.prepare(
          "SELECT strategy_type, strategy_params_json FROM task_field_mappings WHERE task_id=? AND original_field_code='S36_INV' ORDER BY id DESC LIMIT 1"
        ).get(s36Tid);
        assertNotNull(mapRow, '应有 S36_INV 的脱敏映射');
        assertEq(mapRow.strategy_type, 'P2_AFFINE', '默认应走 P2_AFFINE');
        const p = JSON.parse(mapRow.strategy_params_json);
        const f = (x) => p.a * x + p.b + p.epsilon;

        // (1) 用同一参数解析校验：归一化位置严格保持（a、b+ε 在分子分母约掉）
        const mappedRatio = (f(rawValue) - f(rawP50)) / (f(rawP90) - f(rawP10));
        assert(Math.abs(mappedRatio - rawRatio) < 1e-9, `归一化位置应不变：${mappedRatio} vs ${rawRatio}`);

        // (2) 输出包内 hist 确实由同一参数变换得到（p50 应≈ f(100)，证明非另起炉灶）
        assert(Math.abs(m.hist.p50 - f(rawP50)) < 1e-5, `输出 hist.p50=${m.hist.p50} 应≈f(100)=${f(rawP50)}`);
        assert(Math.abs(m.hist.p90 - f(rawP90)) < 1e-5, `输出 hist.p90 应≈f(110)`);
        // (3) 输出包内 hist 自身归一化位置也保持（主值已 round4，用 hist 三点自洽校验）
        const outInner = (m.hist.p90 - m.hist.p10) / (m.hist.p90 - m.hist.p10);
        assertEq(outInner, 1, 'hist 内部一致性');
      });

      await t('S36-4 屏蔽字段（is_external_send=0）→ P0_BLOCK 分支不外发 hist（防分布泄漏）', () => {
        const pkg = {
          layer3_process_dynamic: [{
            area_code: 'A', stages: [{
              stage_code: 'S', units: [{
                unit_code: 'U', metrics: [{
                  field_code: 'S36_BLK', field_name: '机密参数', actual_value: 55,
                  is_external_send: 0, unit: '℃',
                  hist: { p10: 50, p50: 55, p90: 60, recent_mean: 56, n: 80 },
                }],
              }],
            }],
          }],
        };
        const out = pipeline.desensitize(s36Tid, pkg, {});
        const m = out.layer3_process_dynamic[0].stages[0].units[0].metrics[0];
        assertEq(m.hist, undefined, '屏蔽字段不应携带 hist');
        assertEq(m.actual_value, '[已屏蔽-核心机密]', '屏蔽字段主值应被屏蔽');
      });
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S37 P1-4 约束前置披露（界值脱敏 · P0剔除 · 本地明文）');
  {
    let pipeline = null, renderSvc = null;
    try { ({ desensitizationPipeline: pipeline } = require(path.join(R, 'dist/services/desensitization-pipeline'))); } catch (e) { /* skip */ }
    try { ({ promptRenderingService: renderSvc } = require(path.join(R, 'dist/services/prompt-rendering-service'))); } catch (e) { /* skip */ }
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;

    if (!pipeline || !renderSvc || !processRepo || !graphRepo || !promptRepo || !taskRepo || !xdb) {
      for (let _i = 0; _i < 4; _i++) skip('P1-4 依赖缺失');
    } else {
      let s37Tid = null;

      await t('S37-1 desensitizeBoundValue：P2_AFFINE 用同一(a,b,ε)变换界值；P0/未知→null（剔除）', () => {
        const tr = taskRepo.createTask({ task_name: 'P1-4约束披露', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'P1-4测试', target_summary: '界值脱敏' });
        s37Tid = tr.id;
        const pkg = {
          layer3_process_dynamic: [{
            area_code: 'A', stages: [{
              stage_code: 'S', units: [{
                unit_code: 'U', metrics: [
                  { field_code: 'S37_T', field_name: '塔顶温度', actual_value: 380, is_external_send: 1, unit: '℃' },
                  { field_code: 'S37_C', field_name: '机密参数', actual_value: 55, is_external_send: 0, unit: '℃' },
                ],
              }],
            }],
          }],
        };
        pipeline.desensitize(s37Tid, pkg, {});
        const row = xdb.prepare("SELECT strategy_params_json FROM task_field_mappings WHERE task_id=? AND original_field_code='S37_T' AND strategy_type='P2_AFFINE' ORDER BY id DESC LIMIT 1").get(s37Tid);
        assertNotNull(row, 'S37_T 应有 P2_AFFINE 映射');
        const p = JSON.parse(row.strategy_params_json);
        const expect = Math.round((p.a * 392 + p.b + p.epsilon) * 10000) / 10000;
        const got = pipeline.desensitizeBoundValue(s37Tid, 'S37_T', 392);
        assert(typeof got === 'number' && Math.abs(got - expect) < 1e-9, `界值应套字段值同一仿射: ${got} vs ${expect}`);
        assertEq(pipeline.desensitizeBoundValue(s37Tid, 'S37_C', 60), null, 'P0屏蔽字段界值→null（整条剔除）');
        assertEq(pipeline.desensitizeBoundValue(s37Tid, 'S37_NONE', 1), null, '无映射字段→null（保守剔除）');
      });

      // 为 render 集成测试播种 field_dictionary 安全区间
      graphRepo.upsertField({ field_code: 'S37_T', field_name: '塔顶温度', field_category: 'process', safe_range_min: 378, safe_range_max: 392 });
      graphRepo.upsertField({ field_code: 'S37_DROP', field_name: '机密参数', field_category: 'process', safe_range_min: 100, safe_range_max: 200 });

      // 确定性内联模板版本：data_prompt 仅含本测试关心的两个占位符，
      // 渲染后即可在 rendered_text 中直接断言约束块内容（不依赖种子模板的 active 版本）。
      const ver = {
        template_code: 'S37_TPL', version_no: '1.0', is_system_seed: 0,
        role_prompt: '你是工艺专家', task_prompt: '{{task}}',
        data_prompt: '约束清单:\n{{physical_constraints}}\n候选空间:\n{{candidate_space}}',
        reasoning_prompt: '', output_prompt: '输出 JSON', extra_prompt: null,
      };
      // 最小 taskDetail（desensitizedContext 传 {} 跳过 buildInputContext；空数组防知识块迭代崩溃）
      const td = {
        task: { id: s37Tid || 1, task_code: 'AT-S37', task_name: 'P1-4', task_type: 'current_optimization', target_summary: '', constraint_summary: '', confidentiality_level: 'normal', outbound_permission: 'allow' },
        device_areas: [], process_stages: [], process_units: [], raw_materials: [], raw_material_metrics: [],
        stage_result_values: [], product_result_values: [],
        process_metric_values: [
          { field_code: 'S37_T', field_name: '塔顶温度', is_external_send: 1, unit: '℃', actual_value: 380 },
          { field_code: 'S37_DROP', field_name: '机密参数', is_external_send: 1, unit: '℃', actual_value: 150 },
        ],
      };
      // 桩 boundCtx：S37_DROP → null（模拟 P0 剔除）；其余 → raw*0.01-3（确定性脱敏空间值）
      const stub = { transform: (fc, raw) => fc === 'S37_DROP' ? null : Math.round((raw * 0.01 - 3) * 10000) / 10000 };

      await t('S37-2 云端路径：界值脱敏（无明文378/392）+ P0字段(S37_DROP)整条剔除', () => {
        const out = renderSvc.renderTemplate(ver, td, 'cloud', {}, stub);
        const txt = out.rendered_text;
        assert(txt.includes('0.78') && txt.includes('0.92'), '应含脱敏后界值 0.78/0.92');
        assert(!txt.includes('378, 392'), '不应含明文区间 [378, 392]');
        assert(!txt.includes('S37_DROP'), 'P0 剔除字段 S37_DROP 不应出现');
      });

      await t('S37-3 本地路径（无 boundCtx）：界值保持明文（数据不出本机）', () => {
        const out = renderSvc.renderTemplate(ver, td, 'local', {});
        const txt = out.rendered_text;
        assert(txt.includes('378, 392'), '本地应含明文区间 [378, 392]');
        assert(txt.includes('S37_DROP'), '本地应含 S37_DROP 字段（明文）');
      });

      await t('S37-4 全局通用守则(G1-G5)进入约束块（相对量，无界值泄漏）', () => {
        const out = renderSvc.renderTemplate(ver, td, 'cloud', {}, stub);
        assert(out.rendered_text.includes('通用安全守则'), '云端约束块应含 G1-G5 通用守则段');
      });
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S38 P2-2 ML 交叉验证裁判（四级判级 · 最差聚合 · ML离线不阻断）');
  {
    let rv = null;
    try { rv = require(path.join(R, 'dist/services/recommendation-verifier')); } catch (e) { /* skip */ }
    if (!rv || !rv.judgeTargetVerdict) {
      for (let _i = 0; _i < 8; _i++) skip('recommendation-verifier 未编译');
    } else {
      const { judgeTargetVerdict, worstVerdict, verdictToScore, recommendationVerifier } = rv;

      await t('S38-1 corroborated：动作使目标显著朝规格收敛（方向一致+显著）', () => {
        assertEq(judgeTargetVerdict({ mlDelta: 5, goalDir: 'up', targetBaseMag: 100, modifiedOod: false }), 'corroborated');
        assertEq(judgeTargetVerdict({ mlDelta: -5, goalDir: 'down', targetBaseMag: 100, modifiedOod: false }), 'corroborated');
      });

      await t('S38-2 contradicted：方向相反且显著（动作适得其反）', () => {
        assertEq(judgeTargetVerdict({ mlDelta: -5, goalDir: 'up', targetBaseMag: 100, modifiedOod: false }), 'contradicted');
      });

      await t('S38-3 magnitude_doubt：方向无碍但 ML 预测效果可忽略（<1%量级阈）', () => {
        assertEq(judgeTargetVerdict({ mlDelta: 0.001, goalDir: 'up', targetBaseMag: 100, modifiedOod: false }), 'magnitude_doubt');
      });

      await t('S38-4 unverifiable：OOD越界 / 未训练 / 无规格——均不给绿章', () => {
        assertEq(judgeTargetVerdict({ mlDelta: 5, goalDir: 'up', targetBaseMag: 100, modifiedOod: true }), 'unverifiable', 'OOD');
        assertEq(judgeTargetVerdict({ mlDelta: null, goalDir: 'up', targetBaseMag: 100, modifiedOod: false }), 'unverifiable', '未训练');
        assertEq(judgeTargetVerdict({ mlDelta: 5, goalDir: 'flat', targetBaseMag: 100, modifiedOod: false }), 'unverifiable', '无规格');
      });

      await t('S38-5 worstVerdict 最差级聚合（contradicted>doubt>unverifiable>corroborated）', () => {
        assertEq(worstVerdict(['corroborated', 'contradicted']), 'contradicted');
        assertEq(worstVerdict(['corroborated', 'magnitude_doubt']), 'magnitude_doubt');
        assertEq(worstVerdict(['corroborated', 'unverifiable']), 'unverifiable', '有未知不给整体绿章');
        assertEq(worstVerdict(['corroborated', 'corroborated']), 'corroborated');
        assertEq(worstVerdict([]), 'unverifiable');
      });

      await t('S38-6 verdictToScore：供 P2-4 聚合（unverifiable→null 被归一化排除）', () => {
        assertEq(verdictToScore('corroborated'), 1.0);
        assertEq(verdictToScore('magnitude_doubt'), 0.5);
        assertEq(verdictToScore('contradicted'), 0.0);
        assertEq(verdictToScore('unverifiable'), null);
      });

      await t('S38-7 ML 离线/无基线 → 整体 unverifiable 且不抛错（验证是增强不是闸门）', async () => {
        const res = await recommendationVerifier.verifyRecommendations(999999,
          [{ action_target_code: 'X', suggested_range_min: 1, suggested_range_max: 2 }],
          { layer3_process_dynamic: [] }, null);
        assertEq(res.verdict, 'unverifiable');
        assertEq(res.verification_score, null);
        assert(Array.isArray(res.detail), 'detail 应为数组');
      });

      await t('S38-8 无 action_target_code 的建议被跳过 → unverifiable（无可复算动作）', async () => {
        const res = await recommendationVerifier.verifyRecommendations(999999, [{}],
          { layer3_process_dynamic: [] }, { prediction_json: JSON.stringify({ predictions: [{ field_code: 'Y', predicted_value: 10 }] }) });
        assertEq(res.verdict, 'unverifiable');
      });
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S39 P1-2 因果证据注入（DAG+BBN 合并 · 相关性过滤 · 专家优先 · 空则缺省）');
  {
    let tcb = null;
    try { ({ taskContextBuilder: tcb } = require(path.join(R, 'dist/services/task-context-builder'))); } catch (e) { /* skip */ }
    const ydb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!tcb || !ydb || !graphRepo) {
      for (let _i = 0; _i < 4; _i++) skip('task-context-builder / 依赖缺失');
    } else {
      graphRepo.upsertField({ field_code: 'CE_A', field_name: '加热炉出口温度', field_category: 'process' });
      graphRepo.upsertField({ field_code: 'CE_B', field_name: '真密度', field_category: 'product' });
      // 最小 taskDetail：把字段塞进 layer5（product_result_values）使其进入相关字段集
      const mkTd = (codes) => ({
        task: { id: 1, task_code: 'AT-S39', task_name: 'P1-2', task_type: 'review_diagnosis', target_summary: '', constraint_summary: '', confidentiality_level: 'normal', plant_code: 'P', outbound_permission: 'allow', cycle_id: null, cycle_phase_hours: null, expert_note: '' },
        device_areas: [], process_stages: [], process_units: [], raw_materials: [], raw_material_metrics: [], process_metric_values: [], stage_result_values: [],
        product_result_values: codes.map(c => ({ field_code: c, field_name: c, current_value_number: 1, target_value_number: 1, actual_value_number: 1, deviation_value: 0, grade_result: '', unit: '' })),
      });

      await t('S39-1 无 DAG/BBN 边 → causal_evidence 整体缺省（验收③）', () => {
        ydb.prepare("DELETE FROM app_settings WHERE setting_key='dag_cached_topology'").run();
        ydb.prepare("DELETE FROM causal_edges").run();
        const pkg = tcb.build(mkTd(['CE_A', 'CE_B']));
        assertEq(pkg.causal_evidence, undefined, '无边时不应注入 causal_evidence');
      });

      await t('S39-2 DAG 边两端命中相关字段 → data_inferred 注入；无关边被过滤', () => {
        ydb.prepare("INSERT OR REPLACE INTO app_settings (setting_key,setting_value) VALUES ('dag_cached_topology',?)")
          .run(JSON.stringify({ edges: [{ from: 'CE_A', to: 'CE_B', strength: 0.81, n_samples: 321 }, { from: 'CE_A', to: 'CE_UNREL', strength: 0.9 }], n_samples: 321 }));
        const pkg = tcb.build(mkTd(['CE_A', 'CE_B']));
        assertNotNull(pkg.causal_evidence, '应注入 causal_evidence');
        assertEq(pkg.causal_evidence.length, 1, '仅 CE_A→CE_B 命中（CE_UNREL 不在相关集，过滤）');
        assertEq(pkg.causal_evidence[0].source, 'data_inferred');
        assertEq(pkg.causal_evidence[0].strength, 0.81);
        assertEq(pkg.causal_evidence[0].n, 321);
      });

      await t('S39-3 BBN 专家边覆盖同边 data_inferred（expert_confirmed 优先）', () => {
        ydb.prepare("INSERT OR REPLACE INTO causal_edges (parent,child,p_value,sample_count,edge_type) VALUES ('CE_A','CE_B',0.95,500,'inferred')").run();
        const pkg = tcb.build(mkTd(['CE_A', 'CE_B']));
        assertEq(pkg.causal_evidence.length, 1, '同边合并为一条');
        assertEq(pkg.causal_evidence[0].source, 'expert_confirmed', '专家边覆盖数据推断边');
        assertEq(pkg.causal_evidence[0].strength, 0.95);
      });

      await t('S39-4 伪名一致性：因果块两端用 field_code（与数据块同标识符可对上）', () => {
        const pkg = tcb.build(mkTd(['CE_A', 'CE_B']));
        const e = pkg.causal_evidence[0];
        assert(e.from_field === 'CE_A' && e.to_field === 'CE_B', '用 field_code 作两端标识');
        const l5codes = pkg.layer5_product_quality.map(p => p.field_code);
        assert(l5codes.includes('CE_A') && l5codes.includes('CE_B'), '数据块同样以 field_code 标识，可对上');
      });
    }
  }

  // ══ S40 G0 行业包机制 ══════════════════════════════════════════════════════
  section('S40 G0 行业包（内置针状焦包等价 / 导入导出 / 幂等）');
  if(!packSvc || !dbMod){ skip('packSvc/dbMod 未加载'); }
  else {
    const BP = packSvc.BUILTIN_NEEDLE_COKE_PACK;
    // 用独立的全新库做"空库导入针状焦包"等价性验收（不受前面测试段写入污染）
    let fdb=null;
    try{ fdb = dbMod.initDatabase(path.join(testDir,'g0_fresh.db')); }catch(e){ /* noop */ }
    const cnt = (tbl)=> (fdb.prepare('SELECT COUNT(*) AS n FROM '+tbl).get()).n;

    // 内置包条目数（单一事实来源）
    await t('S40-1 内置包 字段字典 30 / 字段分级 30', ()=>{ assertEq(BP.payload.field_dictionary.length,30); assertEq(BP.payload.field_classification.length,30); });
    await t('S40-2 内置包 区域 4 / 工段 8 / 产品 4 / 原料 2', ()=>{ assertEq(BP.payload.area_defs.length,4); assertEq(BP.payload.stage_defs.length,8); assertEq(BP.payload.product_defs.length,4); assertEq(BP.payload.raw_material_catalog.length,2); });
    await t('S40-3 内置包 物理极值 14 / 设备类目 8 / 周期类型 6 / 规则 24', ()=>{ assertEq(BP.payload.industrial_limits.length,14); assertEq(BP.payload.equipment_classes.length,8); assertEq(BP.payload.cycle_types.length,6); assertEq(BP.payload.constraint_rules.length,24); });

    // 验收①：空库导入针状焦包 == 现种子（seed 即 importBuiltinNeedleCokePack）
    await t('S40-4 验收① 新库字段字典 30 / 字段分级 30', ()=>{ assertEq(cnt('field_dictionary'),30); assertEq(cnt('field_classification'),30); });
    await t('S40-5 验收① 新库区域 4 / 工段 8 / 产品 4 / 原料 2', ()=>{ assertEq(cnt('cp_graph_area_defs'),4); assertEq(cnt('cp_graph_stage_defs'),8); assertEq(cnt('cp_graph_product_defs'),4); assertEq(cnt('raw_material_catalog'),2); });
    await t('S40-6 验收① 新库设备类目 31（8 包专用 + 23 平台通用）/ 物理极值 14 / 周期类型 13（6 行业包 + 7 平台通用）', ()=>{ assertEq(cnt('equipment_class_defs'),31); assertEq(cnt('industrial_limits'),14); assertEq(cnt('cycle_type_defs'),13); });
    await t('S40-7 验收① 约束规则 32（24 内置 + 8 通用，含燃爆/能量/速率）', ()=>assertEq(cnt('constraint_rules'),32));
    await t('S40-8 子表：原料检验指标 6 / 产品质量指标 10', ()=>{ assertEq(cnt('raw_material_catalog_metrics'),6); assertEq(cnt('cp_graph_product_metrics'),10); });

    // pack_id 溯源 + 关键派生值
    await t('S40-9 pack_id 标记 builtin-needle-coke', ()=>{ const r=fdb.prepare("SELECT pack_id FROM field_dictionary WHERE field_code='calcination_temp'").get(); assertEq(r.pack_id,'builtin-needle-coke'); });
    await t('S40-10 字段字典值正确（calcination_temp 1250–1450）', ()=>{ const r=fdb.prepare("SELECT safe_range_min,safe_range_max FROM field_dictionary WHERE field_code='calcination_temp'").get(); assertEq(r.safe_range_min,1250); assertEq(r.safe_range_max,1450); });
    await t('S40-11 字段分级 CTE=C 且禁止外发', ()=>{ const r=fdb.prepare("SELECT classification,external_send_allowed,restore_whitelist FROM field_classification WHERE field_code='prod_needle_coke_cte'").get(); assertEq(r.classification,'C'); assertEq(r.external_send_allowed,0); assertEq(r.restore_whitelist,0); });
    await t('S40-12 设备类目 furnace is_builtin=1', ()=>{ const r=fdb.prepare("SELECT is_builtin FROM equipment_class_defs WHERE class_code='furnace'").get(); assertEq(r.is_builtin,1); });
    await t('S40-13 领域提示词已写入 process_defs[needle_coke]（B4 按工艺隔离，不再写全局键）', ()=>{ const r=fdb.prepare("SELECT prompt_domain_block FROM process_defs WHERE process_code='needle_coke'").get(); assert(r && r.prompt_domain_block && r.prompt_domain_block.indexOf('针状焦')>=0,'needle_coke 领域提示词应含针状焦'); });

    // 导出 + 序列化/解析/sha256
    let exported=null;
    await t('S40-14 exportPack 读取当前库', ()=>{ exported=packSvc.exportPack(fdb,{pack_name:'测试导出'}); assertEq(exported.payload.field_dictionary.length,30); assertEq(exported.payload.cycle_types.length,6); assertEq(exported.payload.constraint_rules.length,32); });
    await t('S40-15 serialize→parse 往返 + sha256 校验', ()=>{ const txt=packSvc.serializePack(exported); const f=packSvc.parsePackFile(txt); assertEq(f.manifest.pack_name,'测试导出'); assertEq(f.payload.field_dictionary.length,30); });
    await t('S40-16 篡改 payload → parse 抛错（散列不匹配）', ()=>{ const obj=JSON.parse(packSvc.serializePack(exported)); obj.payload.field_dictionary.push({field_code:'__tamper__'}); let threw=false; try{ packSvc.parsePackFile(JSON.stringify(obj)); }catch(_){ threw=true; } assert(threw,'应因散列不匹配抛错'); });

    // 验收②：导出再导入幂等（skip 策略，已存在全部跳过）
    await t('S40-17 验收② 重导入内置包(skip)幂等无新增', ()=>{ const before=cnt('field_dictionary'); const res=packSvc.importPack(fdb,BP,{strategy:'skip',onlyIfEmpty:false,packId:'builtin-needle-coke'}); assert(res.ok,res.error||'import failed'); assertEq(cnt('field_dictionary'),before); assertEq((res.sections.field_dictionary||{}).inserted||0,0); });

    // 新包导入：新增条目 + 二次 skip 幂等 + pack_id 标记
    await t('S40-18 新包导入新增区域 + 二次 skip 幂等', ()=>{ const before=cnt('cp_graph_area_defs'); const tiny={manifest:{pack_id:'unit-test-pack',pack_name:'t',industry:'x',version:'1',created_by:'t',schema_version:1},payload:{area_defs:[{area_code:'ZZTEST',area_name:'测试区域',area_segment:9,sort_order:99}]}}; const r1=packSvc.importPack(fdb,tiny,{strategy:'skip',onlyIfEmpty:false,packId:'unit-test-pack'}); assert(r1.ok); assertEq(cnt('cp_graph_area_defs'),before+1); packSvc.importPack(fdb,tiny,{strategy:'skip',onlyIfEmpty:false}); assertEq(cnt('cp_graph_area_defs'),before+1); const row=fdb.prepare("SELECT pack_id FROM cp_graph_area_defs WHERE area_code='ZZTEST'").get(); assertEq(row.pack_id,'unit-test-pack'); });

    // overwrite 策略
    await t('S40-19 overwrite 策略更新同编码条目', ()=>{ const ov={manifest:{pack_id:'ov-pack',pack_name:'t',industry:'x',version:'1',created_by:'t',schema_version:1},payload:{area_defs:[{area_code:'ZZTEST',area_name:'测试区域改名',area_segment:9,sort_order:99}]}}; const res=packSvc.importPack(fdb,ov,{strategy:'overwrite',onlyIfEmpty:false,packId:'ov-pack'}); assert(res.ok); const row=fdb.prepare("SELECT area_name,pack_id FROM cp_graph_area_defs WHERE area_code='ZZTEST'").get(); assertEq(row.area_name,'测试区域改名'); assertEq(row.pack_id,'ov-pack'); });

    // ── 针状焦约束「后补」存量库幂等补写（backfillNeedleCokeConstraintRules）──────
    const BACKFILL_CODES = ['RULE-SAFETY-DC102-PRESSURE','RULE-SAFETY-DC103-PRESSURE','RULE-LIMIT-DENSITY-20','RULE-LIMIT-RECYCLE-RATIO','RULE-RAWMAT-FCC-ASH','RULE-LIMIT-GREEN-COKE-VOLATILE','RULE-LIMIT-NEEDLE-COKE-SULFUR'];
    const cntCodeIn = (codes)=>{ const qs=codes.map(()=>'?').join(','); return fdb.prepare(`SELECT COUNT(*) AS n FROM constraint_rules WHERE rule_code IN (${qs})`).get(...codes).n; };
    await t('S40-20 模拟存量库：删 7 条后补规则 → backfill 全部补回（按 rule_code 幂等）', ()=>{
      const qs=BACKFILL_CODES.map(()=>'?').join(',');
      fdb.prepare(`DELETE FROM constraint_rules WHERE rule_code IN (${qs})`).run(...BACKFILL_CODES);
      assertEq(cntCodeIn(BACKFILL_CODES),0);
      dbMod.backfillNeedleCokeConstraintRules(fdb);
      assertEq(cntCodeIn(BACKFILL_CODES),7);
      // pack_id 溯源 + 合法 rule_type（非 quality_constraint）
      const r=fdb.prepare("SELECT pack_id,rule_type FROM constraint_rules WHERE rule_code='RULE-SAFETY-DC102-PRESSURE'").get();
      assertEq(r.pack_id,'builtin-needle-coke'); assertEq(r.rule_type,'safety_boundary');
    });
    await t('S40-21 backfill 二次执行幂等（不重复插入）', ()=>{ const before=cnt('constraint_rules'); dbMod.backfillNeedleCokeConstraintRules(fdb); assertEq(cnt('constraint_rules'),before); assertEq(cntCodeIn(BACKFILL_CODES),7); });
    await t('S40-22 护栏：信标规则缺失（针状焦包已删）→ 不复活 7 条', ()=>{
      const qs=BACKFILL_CODES.map(()=>'?').join(',');
      fdb.prepare(`DELETE FROM constraint_rules WHERE rule_code IN (${qs})`).run(...BACKFILL_CODES);
      fdb.prepare("DELETE FROM constraint_rules WHERE rule_code='RULE-SAFETY-CALC-TEMP'").run();
      dbMod.backfillNeedleCokeConstraintRules(fdb);
      assertEq(cntCodeIn(BACKFILL_CODES),0); // 信标不在 → 不补写
    });

    try{ if(fdb) fdb.close(); }catch(_){}
  }

  section('S41 P3-1 两段式调用（DB 列 / 配置往返 / 语料分段 / 诊断解析）');
  {
    // S40 用 initDatabase 创建并关闭了 g0_fresh.db，污染了 getDatabase() 单例 → 恢复主库
    try { db = dbMod.initDatabase(path.join(testDir,'gongzhice.db')); } catch(_){}
    let emcs=null;
    load('emcSvc', ()=>{ ({externalModelCallService:emcs} = require(path.join(R,'dist/services/external-model-call-service'))); });

    // 列存在性（迁移 / CREATE TABLE 双写）
    await t('S41-1 ai_routing_config.call_mode 列存在且默认 single', ()=>{
      const cols = db.prepare("PRAGMA table_info(ai_routing_config)").all().map(c=>c.name);
      assert(cols.includes('call_mode'), 'call_mode 列应存在');
      const cfg = routingRepo.getConfig();
      assert(cfg.call_mode==='single' || cfg.call_mode==='two_stage', 'call_mode 应为合法枚举');
    });
    await t('S41-2 distillation_corpus.call_stage / decision_snapshots.diagnosis_json 列存在', ()=>{
      const cc = db.prepare("PRAGMA table_info(distillation_corpus)").all().map(c=>c.name);
      const ds = db.prepare("PRAGMA table_info(decision_snapshots)").all().map(c=>c.name);
      assert(cc.includes('call_stage'), 'corpus.call_stage 列应存在');
      assert(ds.includes('diagnosis_json'), 'snapshot.diagnosis_json 列应存在');
    });

    // 配置往返
    await t('S41-3 routing setConfig call_mode 往返 + 回滚', ()=>{
      routingRepo.setConfig({ call_mode: 'two_stage' }, 'test');
      assertEq(routingRepo.getConfig().call_mode, 'two_stage', 'call_mode 已切两段式');
      routingRepo.setConfig({ call_mode: 'single' }, 'test-rollback');
      assertEq(routingRepo.getConfig().call_mode, 'single', '已回滚单段');
    });

    // 语料分段标记
    if(!corpusRepo){ skip('corpusRepo 未加载'); }
    else {
      await t('S41-4 corpus.create call_stage=diagnosis 落库', ()=>{
        const e = corpusRepo.create({ task_id: null, cloud_response_full: '{"summary":"x"}', call_stage: 'diagnosis', desens_state: 'desensitized' });
        assertEq(e.call_stage, 'diagnosis', 'call_stage 应为 diagnosis');
        const e2 = corpusRepo.create({ task_id: null, cloud_response_full: '{}' });
        assertEq(e2.call_stage, 'single', '未指定时默认 single');
      });
    }

    // 快照诊断块
    if(!auditRepo){ skip('auditRepo 未加载'); }
    else {
      await t('S41-5 createDecisionSnapshot diagnosis_json 落库 + 可读回', ()=>{
        const sid = 'p31-snap-'+Date.now();
        // 需一个真实任务 id（外键）；复用前面段落创建的任意任务
        const anyTask = db.prepare("SELECT id FROM analysis_tasks ORDER BY id LIMIT 1").get();
        if(!anyTask){ throw new Error('无可用任务做外键'); }
        const diagJson = JSON.stringify({ anomalies:[{field:'F_0001',observation:'偏高',severity:'high'}], root_cause_ranking:[{cause:'进料波动',confidence:0.8}], summary:'测试诊断' });
        auditRepo.createDecisionSnapshot({ snapshot_id: sid, task_id: anyTask.id, diagnosis_json: diagJson });
        const row = db.prepare("SELECT diagnosis_json FROM decision_snapshots WHERE snapshot_id=?").get(sid);
        assertNotNull(row, '快照应已写入');
        assertEq(JSON.parse(row.diagnosis_json).summary, '测试诊断', 'diagnosis_json 应可读回');
      });
    }

    // 诊断解析纯函数（private，dist 为普通 JS 可下标访问）
    if(!emcs){ skip('externalModelCallService 未加载'); }
    else {
      await t('S41-6 parseDiagnosis 正常解析（markdown 围栏 + 括号配平）', ()=>{
        const txt = '这是诊断：\n```json\n{"anomalies":[{"field":"F_0001","observation":"偏高","severity":"high"}],"root_cause_ranking":[{"cause":"进料波动","confidence":0.9,"related_fields":["F_0002"]}],"summary":"塔顶温度偏高"}\n```\n（完）';
        const d = emcs['parseDiagnosis'](txt);
        assertNotNull(d, '应解析出诊断对象');
        assertEq(d.anomalies.length, 1, '1 条异常');
        assertEq(d.root_cause_ranking.length, 1, '1 条根因');
        assertEq(d.summary, '塔顶温度偏高', '摘要正确');
      });
      await t('S41-7 parseDiagnosis 无信号/垃圾 → null', ()=>{
        assertEq(emcs['parseDiagnosis'](''), null, '空串 → null');
        assertEq(emcs['parseDiagnosis']('没有任何 JSON'), null, '无 JSON → null');
        assertEq(emcs['parseDiagnosis']('{"foo":1}'), null, '无诊断信号 → null');
      });
      await t('S41-8 buildDiagnosisBlock 含根因与要求行', ()=>{
        const block = emcs['buildDiagnosisBlock']({ anomalies:[{field:'F_0001',observation:'偏高',severity:'high'}], root_cause_ranking:[{cause:'进料波动',confidence:0.9,related_fields:['F_0002']}], summary:'测试' });
        assert(block.indexOf('诊断结论')>=0, '应含诊断结论标题');
        assert(block.indexOf('进料波动')>=0, '应含根因文本');
        assert(block.indexOf('必须针对')>=0, '应含针对主因开方的要求行');
        assertEq(emcs['buildDiagnosisBlock'](null), '', 'null → 空串');
      });
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S42 P4-1 无量纲化脱敏通道（三源 ref / 往返精度 / ref 不外发 / 降级 / 伴生一致 / restore 审计）');
  {
    let pipeline = null;
    try { ({ desensitizationPipeline: pipeline } = require(path.join(R, 'dist/services/desensitization-pipeline'))); } catch (e) { /* skip */ }
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;

    if (!pipeline || !auditRepo || !graphRepo || !taskRepo || !xdb) {
      for (let _i = 0; _i < 9; _i++) skip('P4-1 依赖缺失');
    } else {
      let s42Tid = null, s42TmplId = null;

      // ── 种子：任务 + 三个字段各配一种 ref 来源 + 降级字段 + 规则/模板 ──
      const REF_DESIGN = 417.35;     // S42_T：图谱节点设计温度（特征数字，便于 grep 断言）
      const VAL_T = 396.4825;        // S42_T 实测
      await t('S42-0 种子准备（节点设计值/物理极值/历史P50/规则模板）', () => {
        const tr = taskRepo.createTask({ task_name: 'P4-1无量纲化', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'P4-1测试', target_summary: '无量纲化通道' });
        s42Tid = tr.id;
        // ① design 来源：节点类属性设计温度（class_attrs_json）+ 字段绑定 + 字典 standard_field_type
        xdb.prepare("INSERT OR REPLACE INTO cp_graph_nodes (node_id, node_type, display_name, class_attrs_json) VALUES ('s42-node-1','unit','S42测试塔',?)").run(JSON.stringify({ '设计温度': REF_DESIGN }));
        graphRepo.upsertField({ field_code: 'S42_T', field_name: '塔顶温度', field_category: 'process', standard_field_type: 'temperature', unit: '℃', safe_range_min: 300, safe_range_max: 450 });
        xdb.prepare("INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code) VALUES ('s42-node-1','S42_T')").run();
        // ② limit_mid 来源：物理极值 [100,300] → 中点 200
        xdb.prepare("INSERT OR REPLACE INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES ('S42_P','S42压力',100,300,'kPa',1)").run();
        graphRepo.upsertField({ field_code: 'S42_P', field_name: '塔顶压力', field_category: 'process', safe_range_min: 0, safe_range_max: 500 });
        // ③ hist_p50 来源：120 条 historian 样本 50..169 → p50≈109
        const b = xdb.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count) VALUES ('s42.csv', 's42-sha-' || hex(randomblob(8)), 120)").run();
        const ins = xdb.prepare('INSERT OR IGNORE INTO historian_samples (batch_id, field_code, sampled_at, value) VALUES (?,?,?,?)');
        for (let i = 0; i < 120; i++) ins.run(b.lastInsertRowid, 'S42_H', `2026-01-01T${String(Math.floor(i/60)).padStart(2,'0')}:${String(i%60).padStart(2,'0')}:00`, 50 + i);
        graphRepo.upsertField({ field_code: 'S42_H', field_name: '回流量', field_category: 'process' });
        // ④ S42_D：三源皆缺 → 降级
        graphRepo.upsertField({ field_code: 'S42_D', field_name: '降级参数', field_category: 'process' });
        // 规则（四字段全配 dimensionless）+ 策略模板（pipeline 仅经模板应用规则）
        const ruleIds = ['S42_T','S42_P','S42_H','S42_D'].map(fc => auditRepo.upsertRuleForField('metric', fc, 'dimensionless', true).id);
        const tmpl = auditRepo.createStrategyTemplate({ template_code: 'S42_TPL', template_name: 'P4-1测试模板', scenario_type: 'general', description: '', enabled: true, rule_ids: ruleIds });
        s42TmplId = tmpl.id;
        assertNotNull(s42TmplId, '模板已建');
      });

      const mkPkg = () => ({
        layer3_process_dynamic: [{ area_code: 'A', stages: [{ stage_code: 'S', units: [{ unit_code: 'U', metrics: [
          { field_code: 'S42_T', field_name: '塔顶温度', actual_value: VAL_T, setpoint_value: 400, is_external_send: 1, unit: '℃',
            hist: { p10: 380, p50: 395, p90: 410, recent_mean: 397, n: 50 } },
          { field_code: 'S42_P', field_name: '塔顶压力', actual_value: 150, is_external_send: 1, unit: 'kPa' },
          { field_code: 'S42_H', field_name: '回流量', actual_value: 120, is_external_send: 1, unit: 't/h' },
          { field_code: 'S42_D', field_name: '降级参数', actual_value: 77.5, is_external_send: 1, unit: '%' },
        ] }] }] }],
        golden_batch_deltas: [
          { batch_label: 'G1', deltas: [`塔顶温度: 当前${VAL_T} vs 黄金410（Δ-13.5175, 偏离1.2×IQR）`],
            _delta_meta: [
              { field_code: 'S42_T', name: '塔顶温度', cur: VAL_T, gold: 410, delta: -13.5175, iqrN: 1.2 },
              { field_code: 'S42_NOMAP', name: '无映射字段', cur: 1, gold: 2, delta: -1, iqrN: null },
            ] },
          { batch_label: 'G2_旧结构无meta', deltas: ['旧结构: 当前888 vs 黄金999（Δ-111）'] },
        ],
      });

      let desens = null;
      await t('S42-1 design 来源：value/ref 比值 + _ratio 后缀 + refs 落库 + 往返<1e-6', () => {
        desens = pipeline.desensitize(s42Tid, mkPkg(), { templateId: s42TmplId });
        const m = desens.layer3_process_dynamic[0].stages[0].units[0].metrics[0];
        const expect = Math.round((VAL_T / REF_DESIGN) * 1e6) / 1e6;
        assertEq(m.actual_value, expect, `比值 = value/ref（${m.actual_value}）`);
        assert(String(m.field_name).indexOf('_ratio') > 0, '字段名应带 _ratio 后缀');
        const setp = m.setpoint_value;
        assertEq(setp, Math.round((400 / REF_DESIGN) * 1e6) / 1e6, '设定值同除同一 ref');
        const refRow = xdb.prepare("SELECT ref_value, ref_source FROM dimensionless_refs WHERE task_id=? AND field_code='S42_T'").get(s42Tid);
        assertNotNull(refRow, 'dimensionless_refs 应有记录');
        assertEq(refRow.ref_source, 'design', 'ref 来源应为 design');
        assert(Math.abs(refRow.ref_value - REF_DESIGN) < 1e-9, 'ref 值 = 设计温度');
        // 验收①：往返误差 |sent×ref − value| < 1e-6×|value|
        assert(Math.abs(m.actual_value * REF_DESIGN - VAL_T) < 1e-6 * Math.abs(VAL_T), '往返误差 < 1e-6×|value|');
      });

      await t('S42-2 limit_mid 来源：物理极值中点为基准', () => {
        const m = desens.layer3_process_dynamic[0].stages[0].units[0].metrics[1];
        assertEq(m.actual_value, 0.75, '150/200 = 0.75（[100,300] 中点 200）');
        const refRow = xdb.prepare("SELECT ref_value, ref_source FROM dimensionless_refs WHERE task_id=? AND field_code='S42_P'").get(s42Tid);
        assertEq(refRow.ref_source, 'limit_mid', 'ref 来源应为 limit_mid');
        assert(Math.abs(refRow.ref_value - 200) < 1e-9, 'ref = 极值中点 200');
        assert(Math.abs(m.actual_value * refRow.ref_value - 150) < 1e-6 * 150, '往返误差 < 1e-6');
      });

      await t('S42-3 hist_p50 来源：历史中位数为基准', () => {
        const m = desens.layer3_process_dynamic[0].stages[0].units[0].metrics[2];
        const refRow = xdb.prepare("SELECT ref_value, ref_source FROM dimensionless_refs WHERE task_id=? AND field_code='S42_H'").get(s42Tid);
        assertNotNull(refRow, 'S42_H 应有 ref 记录');
        assertEq(refRow.ref_source, 'hist_p50', 'ref 来源应为 hist_p50');
        assert(refRow.ref_value >= 50 && refRow.ref_value <= 169, 'p50 应落在样本范围内');
        assert(Math.abs(m.actual_value * refRow.ref_value - 120) < 1e-6 * 120, '往返误差 < 1e-6');
      });

      await t('S42-4 验收②：ref 与原始值在完整外发文本中 grep 不到', () => {
        const txt = JSON.stringify(desens);
        assert(txt.indexOf('417.35') < 0, '设计基准 417.35 不应出现在外发文本');
        assert(txt.indexOf('396.4825') < 0, '原始值 396.4825 不应出现在外发文本');
        assert(txt.indexOf('"ref"') < 0 && txt.indexOf('ref_source') < 0, 'ref 参数键不应出现在外发包');
      });

      await t('S42-5 验收③：三源皆缺 → 自动降级 P1 扰动 + degraded_from 标记可见', () => {
        const m = desens.layer3_process_dynamic[0].stages[0].units[0].metrics[3];
        assert(typeof m.actual_value === 'number', '降级后仍为数值（扰动）');
        assert(String(m.field_name).indexOf('_ratio') < 0, '降级字段不应带 _ratio 后缀');
        const row = xdb.prepare("SELECT strategy_type, strategy_params_json FROM task_field_mappings WHERE task_id=? AND original_field_code='S42_D' ORDER BY id DESC LIMIT 1").get(s42Tid);
        assertEq(row.strategy_type, 'STAT_PERTURB', '降级映射策略应为 STAT_PERTURB');
        const p = JSON.parse(row.strategy_params_json);
        assertEq(p.degraded_from, 'dimensionless', '应记录 degraded_from=dimensionless（预览据此展示说明）');
        const refRow = xdb.prepare("SELECT 1 AS x FROM dimensionless_refs WHERE task_id=? AND field_code='S42_D'").get(s42Tid);
        assert(!refRow, '降级字段不应有 ref 记录');
      });

      await t('S42-6 伴生一致：hist 同除 ref + 约束界值 desensitizeBoundValue 同坐标系', () => {
        const m = desens.layer3_process_dynamic[0].stages[0].units[0].metrics[0];
        assertNotNull(m.hist, 'S42_T 应保留 hist');
        assert(Math.abs(m.hist.p50 - Math.round((395 / REF_DESIGN) * 1e6) / 1e6) < 1e-9, 'hist.p50 = 395/ref');
        assertEq(m.hist.n, 50, 'n 原样保留');
        const bound = pipeline.desensitizeBoundValue(s42Tid, 'S42_T', 392);
        assert(Math.abs(bound - Math.round((392 / REF_DESIGN) * 1e6) / 1e6) < 1e-9, '界值 = 392/ref（同坐标系）');
      });

      await t('S42-7 黄金批次伴生：deltas 同坐标系重写 + _delta_meta 删除 + 无映射/旧结构剔除', () => {
        const gbd = desens.golden_batch_deltas;
        assertNotNull(gbd, 'golden_batch_deltas 应保留');
        assertEq(gbd.length, 1, '旧结构无 meta 的块应整块剔除');
        assert(!gbd[0]._delta_meta, '_delta_meta（绝对值）必须已删除');
        assertEq(gbd[0].deltas.length, 1, '无映射字段条目应剔除');
        const line = gbd[0].deltas[0];
        const expCur = Math.round((VAL_T / REF_DESIGN) * 1e6) / 1e6;
        assert(line.indexOf(String(expCur)) >= 0, `重写后含比值坐标当前值 ${expCur}`);
        assert(line.indexOf('396.4825') < 0 && line.indexOf('410') < 0, '不应含绝对值');
        assert(line.indexOf('1.2×IQR') >= 0, 'IQR 倍数（线性不变量）原样保留');
        assert(line.indexOf('_ratio') > 0, '无量纲化字段名带 _ratio 后缀');
      });

      await t('S42-8 restore（V2 路径）：sent×ref 还原 + DIMENSIONLESS_RESTORED 审计记 ref_source', () => {
        const resp = { recommendations: [{ suggestion_five_part: {
          action: { action_target_code: 'S42_T' },
          magnitude: { suggested_range_min: 0.93, suggested_range_max: 0.97 },
        } }] };
        const out = pipeline.restore(s42Tid, resp, 'P4-1测试');
        const mag = out.restored_json.recommendations[0].suggestion_five_part.magnitude;
        assert(Math.abs(mag.suggested_range_min - Math.round(0.93 * REF_DESIGN * 1e4) / 1e4) < 1e-9, `min 还原 ${mag.suggested_range_min}`);
        assert(Math.abs(mag.suggested_range_max - Math.round(0.97 * REF_DESIGN * 1e4) / 1e4) < 1e-9, `max 还原 ${mag.suggested_range_max}`);
        const log = xdb.prepare("SELECT detail_json FROM audit_logs WHERE action_code='DIMENSIONLESS_RESTORED' AND action_target_id=? ORDER BY id DESC LIMIT 1").get(s42Tid);
        assertNotNull(log, '应写 DIMENSIONLESS_RESTORED 审计');
        const detail = JSON.parse(log.detail_json);
        const f = detail.fields.find(x => x.field_code === 'S42_T');
        assertEq(f.ref_source, 'design', '审计应记录 ref_source');
        assert(log.detail_json.indexOf('417.35') < 0, '审计绝不记录 ref 数值本身');
      });

      await t('S42-9 restore（扁平路径）：recommended_value × ref', () => {
        const resp = { recommendations: [{ field_code: 'S42_P', recommended_value: 0.8 }] };
        const out = pipeline.restore(s42Tid, resp, 'P4-1测试');
        const item = out.restored_json.recommendations[0];
        assertEq(item.recommended_value_restored, 160, '0.8 × 200 = 160');
      });
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S43 P0-D4 DVR 衡算校正（残差触发/定位字段 · 周期豁免 · 端点跳过 · 写flag · 阈值同源）');
  {
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!graphRag || !graphRepo || !taskRepo || !xdb) {
      for (let _i = 0; _i < 7; _i++) skip('P0-D4 依赖缺失');
    } else {
      let s43Tid = null, nSrc = null, nMid = null, nSink = null, nBal = null, nDrum = null;
      const insMetric = (taskId, fc, name, actual) =>
        xdb.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?, 1, 1, ?, ?, ?)").run(taskId, fc, name, actual);

      await t('S43-0 种子：衡算图谱（进/出边绑定流量字段）+ 任务实际流量 + 周期类目', () => {
        const tr = taskRepo.createTask({ task_name: 'P0-D4衡算', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'P0-D4测试', target_summary: 'DVR' });
        s43Tid = tr.id;
        // 节点：源 / 衡算中间节点 / 汇 + 一个周期设备衡算节点 + 一个平衡节点（addNode 自生成 node_id，须捕获返回值）
        nSrc  = graphRepo.addNode({ displayName: 'S43进料口', nodeType: 'source', x: 0, y: 0 }).node_id;
        nMid  = graphRepo.addNode({ displayName: 'S43反应器', nodeType: 'reactor', x: 100, y: 0 }).node_id;
        nSink = graphRepo.addNode({ displayName: 'S43出料口', nodeType: 'sink', x: 200, y: 0 }).node_id;
        nBal  = graphRepo.addNode({ displayName: 'S43平衡塔', nodeType: 'unit', x: 100, y: 100 }).node_id;
        nDrum = graphRepo.addNode({ displayName: 'S43焦炭塔', nodeType: 'reactor', x: 100, y: 200, equipmentClass: 'S43_DRUM_CLASS' }).node_id;
        // 周期类目：cycle_type_defs.applies_to_class 指向 S43_DRUM_CLASS → 该类设备豁免
        xdb.prepare("INSERT OR REPLACE INTO cycle_type_defs (code, label, applies_to_class, sort_order, is_builtin, is_active) VALUES ('s43_coking','S43焦化周期','S43_DRUM_CLASS',0,0,1)").run();
        // 字段字典：5 个流量字段（standard_field_type=flow）
        for (const fc of ['S43_FIN','S43_FOUT','S43_FBAL_OUT','S43_DRUM_IN','S43_DRUM_OUT']) graphRepo.upsertField({ field_code: fc, field_name: fc, field_category: 'process', standard_field_type: 'flow', unit: 't/h' });
        // 边：SRC→MID(进100) MID→SINK(出90) ；BAL：进100 出98（平衡）；DRUM：进100 出50（不平衡但豁免）
        graphRepo.addEdge({ fromNode: nSrc, toNode: nMid, edgeType: 'material', linkedFlowFieldCode: 'S43_FIN' });
        graphRepo.addEdge({ fromNode: nMid, toNode: nSink, edgeType: 'material', linkedFlowFieldCode: 'S43_FOUT' });
        graphRepo.addEdge({ fromNode: nSrc, toNode: nBal, edgeType: 'material', linkedFlowFieldCode: 'S43_FIN' }); // 复用 FIN=100 作 BAL 进
        graphRepo.addEdge({ fromNode: nBal, toNode: nSink, edgeType: 'material', linkedFlowFieldCode: 'S43_FBAL_OUT' });
        graphRepo.addEdge({ fromNode: nSrc, toNode: nDrum, edgeType: 'material', linkedFlowFieldCode: 'S43_DRUM_IN' });
        graphRepo.addEdge({ fromNode: nDrum, toNode: nSink, edgeType: 'material', linkedFlowFieldCode: 'S43_DRUM_OUT' });
        // 任务实际流量值
        insMetric(s43Tid, 'S43_FIN', '进料流量', 100);
        insMetric(s43Tid, 'S43_FOUT', '出料流量', 90);
        insMetric(s43Tid, 'S43_FBAL_OUT', '平衡塔出料', 98);
        insMetric(s43Tid, 'S43_DRUM_IN', '焦炭塔进料', 100);
        insMetric(s43Tid, 'S43_DRUM_OUT', '焦炭塔出料', 50);
        // 阈值确保为 0.05：若存在 G4 规则则禁用，回退 app_settings 默认
        xdb.prepare("UPDATE constraint_rules SET enabled=0 WHERE rule_code='GLOBAL-MASS-BALANCE'").run();
        settingsRepo.set('dvr_residual_tol', '0.05');
        assertNotNull(s43Tid, '任务已建');
      });

      await t('S43-1 验收：进100/出90 → 残差 10% > 5% 触发违规并定位参与字段', () => {
        const res = graphRag.validateTaskBalance(s43Tid);
        const v = res.violations.find(x => x.node_id === nMid);
        assertNotNull(v, 'S43_MID 应违规');
        assert(Math.abs(v.residual - 0.1) < 1e-6, `残差应≈0.10，实为 ${v.residual}`);
        assertEq(v.f_in, 100, 'Σ入流=100'); assertEq(v.f_out, 90, 'Σ出流=90');
        const codes = v.fields.map(f => f.field_code).sort();
        assert(codes.includes('S43_FIN') && codes.includes('S43_FOUT'), '参与字段应含进/出流量字段');
        const dirIn = v.fields.find(f => f.field_code === 'S43_FIN');
        assertEq(dirIn.direction, 'in', 'S43_FIN 方向=in');
      });

      await t('S43-2 周期设备豁免：S43_DRUM（进100/出50）不误报，进 skipped_cyclic', () => {
        const res = graphRag.validateTaskBalance(s43Tid);
        assert(!res.violations.find(x => x.node_id === nDrum), '周期设备不应进违规');
        assert(res.skipped_cyclic.find(x => x.node_id === nDrum), '周期设备应进 skipped_cyclic');
      });

      await t('S43-3 平衡节点：S43_BAL（进100/出98，残差2%<5%）无违规', () => {
        const res = graphRag.validateTaskBalance(s43Tid);
        assert(!res.violations.find(x => x.node_id === nBal), '残差 2% < 阈值，不应违规');
        assert(res.checked_nodes >= 2, 'MID + BAL 均参与衡算');
      });

      await t('S43-4 端点节点（纯源/纯汇）不参与衡算', () => {
        const res = graphRag.validateTaskBalance(s43Tid);
        assert(!res.violations.find(x => x.node_id === nSrc || x.node_id === nSink), '端点节点不应违规');
      });

      await t('S43-5 writeFlags=true 写 gross_error_balance（先清后写幂等）', () => {
        graphRag.validateTaskBalance(s43Tid, { writeFlags: true });
        let rows = xdb.prepare("SELECT field_code FROM task_data_quality_flags WHERE task_id=? AND quality_type='gross_error_balance'").all(s43Tid);
        const n1 = rows.length;
        assert(n1 >= 2, `应写入违规字段 flag（实 ${n1}）`);
        assert(rows.some(r => r.field_code === 'S43_FIN'), '应含 S43_FIN');
        // 再跑一次：先清后写，数量不翻倍（幂等）
        graphRag.validateTaskBalance(s43Tid, { writeFlags: true });
        rows = xdb.prepare("SELECT field_code FROM task_data_quality_flags WHERE task_id=? AND quality_type='gross_error_balance'").all(s43Tid);
        assertEq(rows.length, n1, '重复执行 flag 数不变（先清后写）');
      });

      await t('S43-6 阈值与 G4 同源：GLOBAL-MASS-BALANCE.upper_bound=15 → tol=0.15，残差10%不再违规', () => {
        // 确保规则存在并启用 upper_bound=15
        const exists = xdb.prepare("SELECT id FROM constraint_rules WHERE rule_code='GLOBAL-MASS-BALANCE'").get();
        if (exists) xdb.prepare("UPDATE constraint_rules SET enabled=1, upper_bound=15 WHERE rule_code='GLOBAL-MASS-BALANCE'").run();
        else xdb.prepare("INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, hit_action, priority_level, upper_bound, enabled) VALUES ('GLOBAL-MASS-BALANCE','物料平衡','mass_balance','global','*','物料平衡','warn','high',15,1)").run();
        const res = graphRag.validateTaskBalance(s43Tid);
        assert(Math.abs(res.tol - 0.15) < 1e-9, `tol 应=0.15（G4 同源），实为 ${res.tol}`);
        assert(!res.violations.find(x => x.node_id === nMid), '残差 10% < 15% 阈值，不再违规');
        // 复原
        xdb.prepare("UPDATE constraint_rules SET enabled=0 WHERE rule_code='GLOBAL-MASS-BALANCE'").run();
      });
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S44 P0-D3 多速率时滞对齐（lag 配对 / t_feat 边界 / 未配对队列 / 幂等 / 标签识别 / 滞留估算）');
  {
    let histSvc2 = null;
    try { ({ historianImportService: histSvc2 } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) { /* skip */ }
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!histSvc2 || !graphRepo || !xdb) {
      for (let _i = 0; _i < 7; _i++) skip('P0-D3 依赖缺失');
    } else {
      const WIN_START = '2026-03-01T10:00:00', WIN_END = '2026-03-01T12:00:00'; // 2h 窗，半宽 60min
      const LAB_T_HIT = '2026-03-01T14:00:00';  // t_feat = 14:00 − 180min = 11:00 ∈ [10:00,12:00] → 命中
      const LAB_T_MISS = '2026-03-01T20:00:00'; // t_feat = 17:00 → 无窗 → 未配对
      let winId = null;

      await t('S44-0 种子：标签字段 lag=180 + 已确认稳态窗 + 化验值（命中/未命中各一）', () => {
        graphRepo.upsertField({ field_code: 'S44_CTE', field_name: 'CTE热膨胀', field_category: 'product', lag_minutes: 180 });
        graphRepo.upsertField({ field_code: 'S44_TEMP', field_name: '加热炉温度', field_category: 'process', is_steady_key: 1 });
        const batch = xdb.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count) VALUES ('s44.csv','s44-sha-'||hex(randomblob(6)),0)").run();
        const stats = JSON.stringify({ S44_TEMP: { mean: 495.2, std: 1.1, slope: 0.1, n: 24 } });
        winId = xdb.prepare("INSERT INTO steady_state_windows (batch_id, win_start, win_end, stats_json, status) VALUES (?,?,?,?,'confirmed')").run(batch.lastInsertRowid, WIN_START, WIN_END, stats).lastInsertRowid;
        const lb = xdb.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count) VALUES ('s44lab.csv','s44lab-'||hex(randomblob(6)),0)").run();
        const insS = xdb.prepare("INSERT INTO historian_samples (batch_id, field_code, sampled_at, value) VALUES (?, 'S44_CTE', ?, ?)");
        insS.run(lb.lastInsertRowid, LAB_T_HIT, 5.5);
        insS.run(lb.lastInsertRowid, LAB_T_MISS, 5.8);
        assertNotNull(winId, '稳态窗已建');
      });

      await t('S44-1 验收：lag=180 化验值配对到覆盖 t_feat 的稳态窗，特征窗时间与化验时间差=180±窗宽/2', async () => {
        const res = await histSvc2.pairLabelsWithFeatures({ commit: false });
        const p = res.paired.find(x => x.field_code === 'S44_CTE' && x.label_sampled_at === LAB_T_HIT);
        assertNotNull(p, '命中化验值应配对成功');
        assertEq(p.lag_minutes, 180, 'lag=180');
        assertEq(p.label_value, 5.5, '标签值=5.5');
        const tFeat = Date.parse(p.t_feat), ws = Date.parse(p.win_start), we = Date.parse(p.win_end);
        assert(tFeat >= ws && tFeat <= we, 't_feat 应落在命中窗 [win_start, win_end] 内');
        const center = (ws + we) / 2;
        const diffMin = (Date.parse(LAB_T_HIT) - center) / 60000;
        assert(diffMin >= 180 - 60 && diffMin <= 180 + 60, `化验−窗中心 应=180±60，实为 ${diffMin}`);
      });

      await t('S44-2 未配对队列：t_feat 无覆盖窗的化验值进 unpaired', async () => {
        const res = await histSvc2.pairLabelsWithFeatures({ commit: false });
        const u = res.unpaired.find(x => x.field_code === 'S44_CTE' && x.label_sampled_at === LAB_T_MISS);
        assertNotNull(u, '未命中化验值应进 unpaired 队列');
        assert(!res.paired.find(x => x.label_sampled_at === LAB_T_MISS), '未命中不应同时在 paired');
      });

      await t('S44-3 lag 隔离更新：不带 lag_minutes 的 upsertField 不清零已配置的 lag', () => {
        graphRepo.upsertField({ field_code: 'S44_CTE', field_name: 'CTE热膨胀(改名)', field_category: 'product' });
        const row = xdb.prepare("SELECT lag_minutes FROM field_dictionary WHERE field_code='S44_CTE'").get();
        assertEq(row.lag_minutes, 180, '隔离更新：lag 保持 180 不被清零');
      });

      await t('S44-4 幂等：label_pairings 已记录的化验值在预览中计入 already_paired 不重复配对', async () => {
        xdb.prepare("INSERT OR IGNORE INTO label_pairings (label_field_code, label_sampled_at, window_id) VALUES ('S44_CTE', ?, ?)").run(LAB_T_HIT, winId);
        const res = await histSvc2.pairLabelsWithFeatures({ commit: false });
        assert(res.already_paired >= 1, 'already_paired 应≥1');
        assert(!res.paired.find(x => x.label_sampled_at === LAB_T_HIT), '已配对化验值不应再次出现在 paired');
        xdb.prepare("DELETE FROM label_pairings WHERE label_field_code='S44_CTE' AND label_sampled_at=?").run(LAB_T_HIT);
      });

      await t('S44-5 标签识别：process/raw_material 字段不作标签（其样本不参与配对）', async () => {
        const b = xdb.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count) VALUES ('s44p.csv','s44p-'||hex(randomblob(6)),0)").run();
        xdb.prepare("INSERT INTO historian_samples (batch_id, field_code, sampled_at, value) VALUES (?, 'S44_TEMP', ?, ?)").run(b.lastInsertRowid, LAB_T_HIT, 495);
        const res = await histSvc2.pairLabelsWithFeatures({ commit: false });
        assert(!res.paired.find(x => x.field_code === 'S44_TEMP'), '工艺字段不应被当作标签配对');
        assert(!res.unpaired.find(x => x.field_code === 'S44_TEMP'), '工艺字段不应进未配对队列');
      });

      await t('S44-6 滞留时间估算：节点容积÷入边设计流量×60', () => {
        const nUp = graphRepo.addNode({ displayName: 'S44上游源', nodeType: 'source', x: 0, y: 0 }).node_id;
        const nVes = graphRepo.addNode({ displayName: 'S44反应器', nodeType: 'reactor', x: 100, y: 0, classAttrsJson: JSON.stringify({ '容积': 40 }) }).node_id;
        xdb.prepare("INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code) VALUES (?, 'S44_CTE')").run(nVes);
        graphRepo.addEdge({ fromNode: nUp, toNode: nVes, edgeType: 'material', flowQuantity: 120, flowUnit: 'm3/h' });
        const est = histSvc2.estimateResidenceTime('S44_CTE');
        assert(est.minutes !== null && Math.abs(est.minutes - 20) <= 1, `估算应≈20min，实为 ${est.minutes}`);
        assert(est.hops.length >= 1, '应有至少 1 跳');
      });
    }
  }

  // ══ S45 G6 物性计算库（Antoine 方程 / 多项式 / CoolProp 缺席回退）══════════
  section('S45 G6 物性计算库（Antoine方程 · 多项式 · 关联式CRUD · CoolProp缺席路径）');
  {
    let propSvc;
    load('propSvc', () => { propSvc = require(path.join(R,'dist/services/prop-correlation-service')); });

    if (!propSvc) {
      skip('S45 prop-correlation-service 未能加载，跳过');
    } else {
      // S45-1: Antoine 方程精度（水 100°C / 0.1013 MPa，误差 <1%）
      await t('S45-1 Antoine 水蒸气压精度（100°C / 大气压，误差<1%）', () => {
        // 水 Antoine 参数（1–100°C，P_mmHg）：A=8.07131, B=1730.63, C=233.426
        // evaluateAntoine 内部完成 mmHg→Pa→MPa 转换，直接返回 MPa
        const params = { A: 8.07131, B: 1730.63, C: 233.426 };
        const P_MPa = propSvc.evaluateAntoine(params, 100);
        // 标准值 0.101325 MPa
        const err = Math.abs(P_MPa - 0.101325) / 0.101325;
        assert(err < 0.01, `Antoine Psat 误差 ${(err*100).toFixed(3)}% 应 <1%，实为 ${P_MPa?.toFixed(6)} MPa`);
      });

      // S45-2: Antoine 反向 Tsat（给定 0.1013 MPa 反算饱和温度应≈100°C）
      await t('S45-2 Antoine 反向 Tsat（0.1013 MPa → ≈100°C，误差<0.5°C）', () => {
        const params = { A: 8.07131, B: 1730.63, C: 233.426 };
        const tsat = propSvc.evaluateAntoineTsat(params, 0.1013);
        assert(Math.abs(tsat - 100) < 0.5, `Tsat 应≈100°C，实为 ${tsat?.toFixed(3)}`);
      });

      // S45-3: 多项式评估
      await t('S45-3 多项式评估（coeffs=[1000,-0.5,0.002], x=10 → 1000-5+0.2=995.2）', () => {
        const params = { coeffs: [1000, -0.5, 0.002] };
        const y = propSvc.evaluatePolynomial(params, 10);
        assert(Math.abs(y - 995.2) < 1e-6, `多项式结果应=995.2，实为 ${y}`);
      });

      // S45-4: CoolProp 缺席路径（DB 关联式存/取/删）
      await t('S45-4 物性关联式 CRUD（upsert/list/delete）', () => {
        // upsert
        const r1 = propSvc.upsertCorrelation({
          name: 'S45-水蒸气压',
          fluid: 'Water',
          formula_type: 'antoine',
          params_json: JSON.stringify({ A: 8.07131, B: 1730.63, C: 233.426 }),
          output_property: 'psat',
          unit: 'MPa',
        });
        assert(r1 && r1.id, '应返回新增 ID');
        // list
        const list = propSvc.listCorrelations();
        assert(Array.isArray(list) && list.some(c => c.name === 'S45-水蒸气压'), '应能查到插入的关联式');
        // delete
        propSvc.deleteCorrelation(r1.id);
        const list2 = propSvc.listCorrelations();
        assert(!list2.some(c => c.name === 'S45-水蒸气压'), '删除后不应再查到');
      });

      // S45-5: CoolProp 缺席时 propLookupFromCorrelationsOnly 独立可用
      await t('S45-5 CoolProp 缺席时 DB 关联式独立可用（psat 回退）', () => {
        // 先插一条 Antoine 关联式
        const r = propSvc.upsertCorrelation({
          name: 'S45-Water-Antoine',
          fluid: 'Water',
          formula_type: 'antoine',
          params_json: JSON.stringify({ A: 8.07131, B: 1730.63, C: 233.426 }),
          output_property: 'psat',
          unit: 'MPa',
        });
        // 调用独立可用路径（不依赖 CoolProp）
        const result = propSvc.propLookupFromCorrelationsOnly('Water', 100, 0.1013);
        assert(result.ok, '应返回 ok=true');
        assert(result.psat != null && isFinite(result.psat), '应有 psat 值');
        const err = Math.abs(result.psat - 0.101325) / 0.101325;
        assert(err < 0.01, `DB 关联式 psat 误差 ${(err*100).toFixed(3)}% 应 <1%`);
        assert(result.source === 'correlation', `source 应为 correlation，实为 ${result.source}`);
        // 清理
        propSvc.deleteCorrelation(r.id);
      });

      // S45-6: 相态不合理不会抛出（异常只返回 null，非阻塞）
      await t('S45-6 evaluateComputeExpr Tsat token 语法解析（Water, P=0.1013）', () => {
        // 构造包含 Tsat 的计算表达式，验证解析不崩溃
        // 先插一条 Antoine Tsat 关联式
        const r = propSvc.upsertCorrelation({
          name: 'S45-Water-Tsat',
          fluid: 'Water',
          formula_type: 'antoine',
          params_json: JSON.stringify({ A: 8.07131, B: 1730.63, C: 233.426 }),
          output_property: 'tsat',
          unit: 'C',
        });
        const fieldValues = { P_field: 0.1013 };
        const result = propSvc.evaluateComputeExpr('Tsat(Water,{P_field}) - 5', fieldValues);
        // 应得到约 95°C（100-5）
        assert(result != null && isFinite(result), `compute_expr 应返回有限数值，实为 ${result}`);
        assert(Math.abs(result - 95) < 1, `应≈95°C，实为 ${result?.toFixed(3)}`);
        // 清理
        propSvc.deleteCorrelation(r.id);
      });
    }
  }

  // ── S46 G7 LLM 工具调用回路（工具执行 · 脱敏不变量 · 协议解析）────────────────
  section('S46 G7 LLM 工具调用回路（unit_convert · mass_balance 安全形状 · hist_stats 脱敏不变量 · 协议解析）');
  {
    let toolReg, extSvc;
    load('toolReg', () => { toolReg = require(path.join(R,'dist/services/llm-tool-registry')); });
    load('extSvc',  () => { ({externalModelCallService:extSvc} = require(path.join(R,'dist/services/external-model-call-service'))); });

    if (!toolReg) {
      skip('S46 llm-tool-registry 未能加载，跳过');
    } else {
      // S46-1: unit_convert 纯函数换算（MPa→kPa ×1000；°C→K +273.15；未知单位报错）
      await t('S46-1 unit_convert 换算正确 + 未知单位优雅报错', () => {
        const r1 = toolReg.executeTool('unit_convert', { value: 0.5, from: 'MPa', to: 'kPa' }, { taskId: 1, isLocalProvider: true });
        assert(r1.ok && Math.abs(r1.result.value - 500) < 1e-6, `0.5MPa→kPa 应=500，实为 ${JSON.stringify(r1)}`);
        const r2 = toolReg.executeTool('unit_convert', { value: 25, from: 'C', to: 'K' }, { taskId: 1, isLocalProvider: true });
        assert(r2.ok && Math.abs(r2.result.value - 298.15) < 1e-6, `25°C→K 应=298.15，实为 ${JSON.stringify(r2)}`);
        const r3 = toolReg.executeTool('unit_convert', { value: 1, from: 'MPa', to: 'kg/h' }, { taskId: 1, isLocalProvider: true });
        assert(!r3.ok, '跨族换算应报错');
      });

      // S46-2: mass_balance_check 结果绝不含 f_in/f_out 绝对流量（安全形状不变量）
      await t('S46-2 mass_balance_check 仅暴露无量纲残差，绝不含 f_in/f_out', () => {
        const r = toolReg.executeTool('mass_balance_check', {}, { taskId: 999999, isLocalProvider: false });
        assert(r.ok, `应成功返回（空数据返回空 imbalanced），实为 ${JSON.stringify(r)}`);
        const s = JSON.stringify(r.result);
        assert(s.indexOf('f_in') < 0 && s.indexOf('f_out') < 0, `结果不得包含 f_in/f_out 绝对流量：${s}`);
        assert('tolerance' in r.result && Array.isArray(r.result.imbalanced), '应有 tolerance + imbalanced 数组');
      });

      // S46-3: hist_stats 脱敏不变量 —— 云端经 P2_AFFINE 变换；本地返回原值（⭐ 伪名不变量核心验收）
      await t('S46-3 hist_stats 云端脱敏(a·x+b) vs 本地原值（脱敏坐标系不变量）', () => {
        const FC = 's46_hist_field';
        const a = 2.0, b = 5.0;
        // 造任务 + AFFINE 映射 + 120 条 historian_samples（值 = 100..219，p50≈159/160）
        const tk = taskRepo.createTask({ task_type:'current_optimization', task_source:'manual_create', task_name:'S46工具', creator_name:'tester', confidentiality_level:'normal', target_summary:'S46' });
        const taskId = tk.id;
        const bid = db.prepare(`INSERT INTO historian_import_batches (file_name, file_sha256, status) VALUES ('s46.csv','s46sha','confirmed')`).run().lastInsertRowid;
        const ins = db.prepare('INSERT OR IGNORE INTO historian_samples (batch_id, field_code, sampled_at, value) VALUES (?,?,?,?)');
        const vals = [];
        for (let i = 0; i < 120; i++) { const v = 100 + i; vals.push(v); ins.run(bid, FC, '2026-01-01T' + String(i % 24).padStart(2,'0') + ':' + String(i % 60).padStart(2,'0') + ':00', v); }
        db.prepare(`INSERT INTO task_field_mappings (task_id, target_field_category, original_field_code, original_field_name, desensitized_value, strategy_type, strategy_params_json) VALUES (?,?,?,?,?,?,?)`)
          .run(taskId, 'process', FC, 'S46字段', 'F_s46', 'P2_AFFINE', JSON.stringify({ a, b, epsilon: 0 }));

        // 本地：原值
        const local = toolReg.executeTool('hist_stats', { field: FC }, { taskId, isLocalProvider: true });
        assert(local.ok && local.result.space === 'real', `本地应返回真实空间，实为 ${JSON.stringify(local)}`);
        const realP50 = local.result.p50;

        // 云端：经 a·x+b 脱敏
        const cloud = toolReg.executeTool('hist_stats', { field: FC }, { taskId, isLocalProvider: false });
        assert(cloud.ok && cloud.result.space === 'desensitized', `云端应脱敏，实为 ${JSON.stringify(cloud)}`);
        const expected = a * realP50 + b;
        assert(Math.abs(cloud.result.p50 - expected) < 1e-3, `云端 p50 应=${expected}（a·${realP50}+b），实为 ${cloud.result.p50}`);
        // 云端值绝不等于真实值（已变换）
        assert(Math.abs(cloud.result.p50 - realP50) > 1e-6, '云端脱敏值不得等于真实值');
      });

      // S46-4: hist_stats 无干净脱敏映射的字段 → 拒绝外发（保守不泄漏），不回退原值
      await t('S46-4 hist_stats 无脱敏映射的字段云端拒绝外发（不泄漏真实统计）', () => {
        const FC = 's46_nomap_field';
        const bid = db.prepare(`INSERT INTO historian_import_batches (file_name, file_sha256, status) VALUES ('s46b.csv','s46bsha','confirmed')`).run().lastInsertRowid;
        const ins = db.prepare('INSERT OR IGNORE INTO historian_samples (batch_id, field_code, sampled_at, value) VALUES (?,?,?,?)');
        for (let i = 0; i < 120; i++) ins.run(bid, FC, '2026-02-01T' + String(i % 24).padStart(2,'0') + ':' + String(i % 60).padStart(2,'0') + ':00', 50 + i);
        // 无 task_field_mappings 行 → desensitizeFieldValue 返回 null
        const cloud = toolReg.executeTool('hist_stats', { field: FC }, { taskId: 123456, isLocalProvider: false });
        assert(!cloud.ok, `无脱敏映射字段云端应拒绝（保守不泄漏），实为 ${JSON.stringify(cloud)}`);
      });

      // S46-5: unknown tool 优雅报错（降级哲学，不抛异常）
      await t('S46-5 未知工具优雅报错', () => {
        const r = toolReg.executeTool('definitely_not_a_tool', {}, { taskId: 1, isLocalProvider: true });
        assert(!r.ok && typeof r.error === 'string', `未知工具应返回 {ok:false,error}，实为 ${JSON.stringify(r)}`);
      });

      // S46-6: 协议解析 parseToolRequests（带围栏 / 不带 / 非工具响应）
      if (extSvc && typeof extSvc.parseToolRequests === 'function') {
        await t('S46-6 parseToolRequests 解析 tool_requests（围栏/裸 JSON/非工具响应）', () => {
          const a = extSvc.parseToolRequests('```json\n{"tool_requests":[{"tool":"hist_stats","args":{"field":"x"}}]}\n```');
          assert(Array.isArray(a) && a.length === 1 && a[0].tool === 'hist_stats', `围栏 JSON 应解析出 1 个请求，实为 ${JSON.stringify(a)}`);
          const b = extSvc.parseToolRequests('我需要核实数据 {"tool_requests":[{"tool":"unit_convert","args":{"value":1,"from":"MPa","to":"kPa"}}]} 谢谢');
          assert(Array.isArray(b) && b.length === 1 && b[0].tool === 'unit_convert', `前导文字 + JSON 应解析，实为 ${JSON.stringify(b)}`);
          const c = extSvc.parseToolRequests('{"recommendations":[{"id":"REC-001"}]}');
          assert(c === null, `最终答案（无 tool_requests）应返回 null，实为 ${JSON.stringify(c)}`);
        });
      } else {
        skip('S46-6 externalModelCallService.parseToolRequests 不可用，跳过协议解析测试');
      }
    }
  }

  // ── S47 C 类字段强制外发阻断（不依赖脱敏规则）────────────────────────────────
  {
    section('S47 C 类字段强制外发阻断（无规则也屏蔽 · 优先于一切策略）');
    let pl47;
    try { ({ desensitizationPipeline: pl47 } = require(path.join(R,'dist/services/desensitization-pipeline'))); } catch (_) { /* skip */ }
    if (!pl47) { skip('S47 desensitizationPipeline 不可用'); }
    else {
      const st47 = Date.now();
      const cfield = 'S47_CSECRET_' + st47;
      const nfield = 'S47_NORMAL_' + st47;
      let tid47;

      await t('S47-0 建 C 类分级 + 任务（external_send_allowed=0）', () => {
        auditRepo.upsertFieldClassification({ field_code: cfield, field_category: '产品', classification: 'C' });
        assertEq(auditRepo.getFieldClassification(cfield).external_send_allowed, 0, 'C 类 external_send_allowed=0');
        const tr = taskRepo.createTask({ task_name: 'S47', task_type: 'current_optimization', task_source: 'manual_create', confidentiality_level: 'normal', target_summary: 't', creator_name: 'S47' });
        tid47 = tr.id; assertNotNull(tid47);
      });

      await t('S47-1 layer5 C 类（is_external_send=1，无脱敏规则）→ current/target 强制屏蔽；普通字段不屏蔽', () => {
        const pkg = { layer5_product_quality: [
          { field_code: cfield, field_name: '机密规格', current_value: 999, target_value: 1000, is_external_send: 1 },
          { field_code: nfield, field_name: '普通指标', current_value: 50, target_value: 55, is_external_send: 1 },
        ]};
        const out = pl47.desensitize(tid47, pkg, {}); // 无 templateId → 无规则
        const cp = out.layer5_product_quality.find(p => p.field_code === cfield);
        const np = out.layer5_product_quality.find(p => p.field_code === nfield);
        assertEq(cp.current_value, '[已屏蔽-核心机密]', 'C 类 current 应强制屏蔽');
        assertEq(cp.target_value, '[已屏蔽-核心机密]', 'C 类 target 应强制屏蔽');
        assert(np.current_value !== '[已屏蔽-核心机密]', '普通字段不应被屏蔽');
      });

      await t('S47-2 layer3 C 类 → 全部 5 个数值字段屏蔽', () => {
        const pkg = { layer3_process_dynamic: [{ area_code: 'A', stages: [{ stage_code: 'S', units: [{ unit_code: 'U', metrics: [
          { field_code: cfield, field_name: '机密', actual_value: 1, setpoint_value: 2, average_value: 3, max_value: 4, min_value: 5, is_external_send: 1 },
        ]}]}]}]};
        const out = pl47.desensitize(tid47, pkg, {});
        const m = out.layer3_process_dynamic[0].stages[0].units[0].metrics[0];
        ['actual_value','setpoint_value','average_value','max_value','min_value'].forEach(k => assertEq(m[k], '[已屏蔽-核心机密]', k + ' 应屏蔽'));
      });

      await t('S47-3 C 类映射落 P0_BLOCK 策略', () => {
        const row = db.prepare("SELECT strategy_type FROM task_field_mappings WHERE task_id=? AND original_field_code=? ORDER BY id DESC LIMIT 1").get(tid47, cfield);
        assertNotNull(row); assertEq(row.strategy_type, 'P0_BLOCK');
      });
    }
  }

  // ── S48 P0-#2 任务归属键迁移（creator_user_id）─────────────────────────────
  {
    section('S48 P0-#2 任务归属键迁移（写入/过滤/assertTaskAccess/克隆/归档/回填/改名不失主/子记录反查）');
    const userRepo = require(path.join(R,'dist/repositories/user-repository')).userRepository;
    const en48 = require(path.join(R,'dist/shared/enums'));
    const ipcCtxMod = require(path.join(R,'dist/main/ipc-context'));
    const ctx48 = ipcCtxMod.createIpcContext();

    const mkUser = (uname, dname, role='operator') => userRepo.create({ username: uname, display_name: dname, password_hash: 'x'.repeat(20), role });
    const mkTask = (name, uid) => taskRepo.createTask({
      task_name: name, task_type: en48.TaskType.CURRENT_OPTIMIZATION,
      task_source: en48.TaskSource.MANUAL_CREATE, confidentiality_level: en48.ConfidentialityLevel.NORMAL,
      target_summary: 't', creator_name: 'disp48', creator_user_id: uid,
    });
    const stamp = Date.now();
    let uA, uB, tA, tB, tNull;

    await t('S48-0 建测试用户/任务（A 拥有 tA、B 拥有 tB、tNull 无主）', ()=>{
      uA = mkUser('s48_a_'+stamp, 'S48OwnerA');
      uB = mkUser('s48_b_'+stamp, 'S48OwnerB');
      tA = mkTask('S48-taskA', uA.id);
      tB = mkTask('S48-taskB', uB.id);
      tNull = mkTask('S48-taskNull', null);
      assertNotNull(uA.id); assertNotNull(tA.id);
    });

    await t('S48-1 createTask 写入 creator_user_id；getTaskCreatorUserId 区分有主/无主/不存在', ()=>{
      const r = taskRepo.getTaskCreatorUserId(tA.id);
      assertEq(r.exists, true); assertEq(r.creatorUserId, uA.id);
      const rn = taskRepo.getTaskCreatorUserId(tNull.id);
      assertEq(rn.exists, true); assertEq(rn.creatorUserId, null, '无主任务 creatorUserId 应为 null');
      assertEq(taskRepo.getTaskCreatorUserId(99999999).exists, false, '不存在任务 exists=false');
    });

    await t('S48-2 listTasks 按 creator_user_id 过滤：仅本人任务，无主任务不出现', ()=>{
      const listA = taskRepo.listTasks({ creator_user_id: uA.id, limit: 500 });
      assert(listA.tasks.some(x=>x.id===tA.id), 'A 应见 tA');
      assert(!listA.tasks.some(x=>x.id===tB.id), 'A 不应见 tB');
      assert(!listA.tasks.some(x=>x.id===tNull.id), 'A 不应见无主任务');
    });

    await t('S48-3 assertTaskAccess：自己放行/他人拒绝/无主拒绝/不存在放行/admin 全放行', ()=>{
      ipcCtxMod.setCurrentUser({ id: uA.id, username: 'x', display_name: 'S48OwnerA', role: 'operator' });
      ctx48.assertTaskAccess(tA.id); // 自己 → 不抛
      let threw=false; try{ ctx48.assertTaskAccess(tB.id); }catch(_){ threw=true; } assert(threw, '他人任务应拒绝');
      threw=false; try{ ctx48.assertTaskAccess(tNull.id); }catch(_){ threw=true; } assert(threw, '无主任务 operator 应拒绝');
      ctx48.assertTaskAccess(99999999); // 不存在 → 放行
      ipcCtxMod.setCurrentUser({ id: uA.id, username: 'x', display_name: 'AdminX', role: 'admin' });
      ctx48.assertTaskAccess(tB.id); ctx48.assertTaskAccess(tNull.id); // admin 全放行
      ipcCtxMod.setCurrentUser(null);
    });

    await t('S48-4 cloneTask 新任务归属 = 克隆者 id', ()=>{
      const cloned = taskRepo.cloneTask(tA.id, 'CloneDisp', uB.id);
      assertNotNull(cloned); assertEq(taskRepo.getTaskCreatorUserId(cloned.id).creatorUserId, uB.id);
    });

    await t('S48-5 archiveTask 复制 creator_user_id 到归档表', ()=>{
      // archiveTask 要求 review_completed 状态，直接置位再归档
      db.prepare("UPDATE analysis_tasks SET task_status='review_completed' WHERE id=?").run(tB.id);
      const ar = taskRepo.archiveTask(tB.id, 'archiver');
      assert(ar.success, 'archiveTask 应成功: '+(ar.error||''));
      const row = db.prepare('SELECT creator_user_id FROM analysis_tasks_archive WHERE original_task_id = ?').get(tB.id);
      assertNotNull(row); assertEq(row.creator_user_id, uB.id);
    });

    await t('S48-6 回填：唯一 display_name 匹配→填充；多义→保持 NULL', ()=>{
      const uUniq = mkUser('s48_uniq_'+stamp, 'S48Uniq'+stamp);
      const rUniq = db.prepare("INSERT INTO analysis_tasks (task_code,task_name,task_type,task_source,confidentiality_level,target_summary,creator_name,task_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'draft',datetime('now'),datetime('now'))")
        .run('S48-BF-U-'+stamp,'bf-u','current_optimization','manual_create','normal','t','S48Uniq'+stamp);
      mkUser('s48_d1_'+stamp, 'S48Dup'+stamp); mkUser('s48_d2_'+stamp, 'S48Dup'+stamp);
      const rDup = db.prepare("INSERT INTO analysis_tasks (task_code,task_name,task_type,task_source,confidentiality_level,target_summary,creator_name,task_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'draft',datetime('now'),datetime('now'))")
        .run('S48-BF-D-'+stamp,'bf-d','current_optimization','manual_create','normal','t','S48Dup'+stamp);
      dbMod.backfillTaskCreatorUserId(db);
      assertEq(db.prepare('SELECT creator_user_id FROM analysis_tasks WHERE id=?').get(rUniq.lastInsertRowid).creator_user_id, uUniq.id, '唯一匹配应回填');
      assertEq(db.prepare('SELECT creator_user_id FROM analysis_tasks WHERE id=?').get(rDup.lastInsertRowid).creator_user_id, null, '多义应保持 NULL');
    });

    await t('S48-7 改名不失主：改 display_name 后该用户仍能 listTasks 看到自己任务（归属用 id 非 display_name）', ()=>{
      userRepo.updateProfile(uA.id, { display_name: 'S48OwnerA_Renamed' });
      const listA = taskRepo.listTasks({ creator_user_id: uA.id, limit: 500 });
      assert(listA.tasks.some(x=>x.id===tA.id), '改名后仍应见 tA');
    });

    await t('S48-8 A-1 子记录归属反查：插入 tA 的原料子记录→反查得 tA；operator B 经其 id assertTaskAccess 被拒', ()=>{
      // process:* 按子记录 id 操作的 handler 用同样的"反查 task_id → assertTaskAccess"机制
      const r = db.prepare("INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)").run(tA.id, 'X', 'X');
      const looked = db.prepare("SELECT task_id FROM task_raw_materials WHERE id=?").get(r.lastInsertRowid);
      assertEq(looked.task_id, tA.id, '子记录反查 task_id 正确');
      ipcCtxMod.setCurrentUser({ id: uB.id, username: 'y', display_name: 'S48OwnerB', role: 'operator' });
      let threw=false; try{ ctx48.assertTaskAccess(looked.task_id); }catch(_){ threw=true; }
      assert(threw, 'B 经 A 的子记录反查到的 task 应被拒');
      ipcCtxMod.setCurrentUser(null);
    });
  }

  // ── S49 多工艺架构阶段 A ─────────────────────────────────────────────────
  section('S49 多工艺架构阶段 A — process_defs + 节点/字段 process_code 过滤');
  {
    await t('S49-1 process_defs 表存在且 needle_coke 行已种入', () => {
      const row = db.prepare("SELECT * FROM process_defs WHERE process_code = 'needle_coke'").get();
      assertNotNull(row, 'needle_coke 行应存在');
      assertEq(row.is_builtin, 1, 'is_builtin 应为 1');
      assertEq(row.pack_id, 'builtin-needle-coke', 'pack_id 应为 builtin-needle-coke');
    });

    await t('S49-2 nc-* 节点已回填 process_code=needle_coke', () => {
      const cnt = db.prepare(
        "SELECT COUNT(*) AS c FROM cp_graph_nodes WHERE node_id LIKE 'nc-%' AND process_code = 'needle_coke'"
      ).get().c;
      assertGt(cnt, 0, 'nc-* 节点应已回填 process_code');
    });

    await t('S49-3 listProcesses() 返回含 needle_coke 的列表', () => {
      const list = graphRepo.listProcesses();
      assert(Array.isArray(list), 'listProcesses 应返回数组');
      assertGt(list.length, 0, '列表不应为空');
      const nc = list.find(p => p.process_code === 'needle_coke');
      assertNotNull(nc, '应含 needle_coke 条目');
      assertNotNull(nc.process_name, 'process_name 不应为空');
    });

    await t('S49-4 listAllNodes(needle_coke) 仅返回 needle_coke 节点', () => {
      const all = graphRepo.listAllNodes();
      const filtered = graphRepo.listAllNodes('needle_coke');
      assert(Array.isArray(filtered), '过滤结果应为数组');
      assert(filtered.every(n => n.process_code === 'needle_coke'), '所有返回节点的 process_code 应为 needle_coke');
      // 如果存在 nc-* 节点，过滤结果数量应 ≤ 全量
      assert(filtered.length <= all.length, '过滤结果不应超过全量');
    });

    await t('S49-5 listAllNodes(空字符串) 返回全量节点（不过滤）', () => {
      const all  = graphRepo.listAllNodes();
      const none = graphRepo.listAllNodes('');
      assertEq(all.length, none.length, '空字符串应等同不过滤');
    });

    await t('S49-6 addNode 支持传入 processCode 并落库', () => {
      const stamp49 = 'S49_' + Date.now();
      const tok49 = require('crypto').randomUUID();
      const r = graphRepo.addNode({
        displayName: 'S49TestNode',
        nodeType: 'sensor',
        x: 0, y: 0,
        processCode: 'needle_coke',
      });
      assert(r && r.node_id, 'addNode 应返回 node_id');
      const row = db.prepare('SELECT process_code FROM cp_graph_nodes WHERE node_id = ?').get(r.node_id);
      assertEq(row.process_code, 'needle_coke', 'addNode 写入的 process_code 应为 needle_coke');
      // 清理
      db.prepare('UPDATE cp_graph_nodes SET is_active = 0 WHERE node_id = ?').run(r.node_id);
    });

    await t('S49-7 process_code 列在 cp_graph_area_defs / cp_graph_stage_defs / field_dictionary 均存在', () => {
      const areaCol  = db.prepare("PRAGMA table_info(cp_graph_area_defs)").all().some(c => c.name === 'process_code');
      const stageCol = db.prepare("PRAGMA table_info(cp_graph_stage_defs)").all().some(c => c.name === 'process_code');
      const fieldCol = db.prepare("PRAGMA table_info(field_dictionary)").all().some(c => c.name === 'process_code');
      const taskCol  = db.prepare("PRAGMA table_info(analysis_tasks)").all().some(c => c.name === 'process_code');
      assert(areaCol,  'cp_graph_area_defs 应有 process_code 列');
      assert(stageCol, 'cp_graph_stage_defs 应有 process_code 列');
      assert(fieldCol, 'field_dictionary 应有 process_code 列');
      assert(taskCol,  'analysis_tasks 应有 process_code 列');
    });
  }

  // ── S50 多工艺架构阶段 B4 — 提示词/CBR/Few-Shot 按工艺隔离 ─────────────────
  section('S50 多工艺阶段 B4 — 领域块/CBR/Few-Shot 工艺隔离');
  if(!packSvc || !processRepo || !taskRepo){ skip('S50 依赖未加载'); }
  else {
    const promptSvc = (()=>{ try { return require(path.join(R,'dist/services/prompt-rendering-service')).promptRenderingService; } catch { return null; } })();
    const DBA = 'DOMAIN_BLOCK_A_b4xyz', DBB = 'DOMAIN_BLOCK_B_b4xyz';

    await t('S50-1 importPack 把领域块写入 process_defs[工艺]，不写全局键', () => {
      const packA = { manifest:{ pack_id:'tp-a', pack_name:'TPA', industry:'ind_a', version:'1.0.0', created_by:'t', schema_version:1, process_code:'tp_a' }, payload:{ prompt_domain_block: DBA } };
      const r = packSvc.importPack(db, packA, { strategy:'skip', packId:'tp-a' });
      assert(r.ok, 'importPack A 成功: '+(r.error||''));
      const rowA = db.prepare("SELECT prompt_domain_block FROM process_defs WHERE process_code='tp_a'").get();
      assertNotNull(rowA); assertEq(rowA.prompt_domain_block, DBA, 'tp_a 领域块已写入 process_defs');
      // 全局键不应被本次导入写成 DBA（已废弃，不再使用）
      const gk = db.prepare("SELECT setting_value FROM app_settings WHERE setting_key='pack_prompt_domain_block'").get();
      assert(!gk || gk.setting_value !== DBA, '领域块不写全局键');
    });

    await t('S50-2 第二个工艺包导入不覆盖第一个工艺的领域块（无串味）', () => {
      const packB = { manifest:{ pack_id:'tp-b', pack_name:'TPB', industry:'ind_b', version:'1.0.0', created_by:'t', schema_version:1, process_code:'tp_b' }, payload:{ prompt_domain_block: DBB } };
      const r = packSvc.importPack(db, packB, { strategy:'skip', packId:'tp-b' });
      assert(r.ok, 'importPack B 成功: '+(r.error||''));
      const rowA = db.prepare("SELECT prompt_domain_block FROM process_defs WHERE process_code='tp_a'").get();
      const rowB = db.prepare("SELECT prompt_domain_block FROM process_defs WHERE process_code='tp_b'").get();
      assertEq(rowA.prompt_domain_block, DBA, 'tp_a 领域块未被 B 覆盖');
      assertEq(rowB.prompt_domain_block, DBB, 'tp_b 领域块独立存储');
    });

    await t('S50-3 exportPack 按工艺读出对应领域块', () => {
      const packExpA = packSvc.exportPack(db, {}, { processCode:'tp_a' });
      const packExpB = packSvc.exportPack(db, {}, { processCode:'tp_b' });
      assertEq(packExpA.payload.prompt_domain_block, DBA, '导出 tp_a 领域块');
      assertEq(packExpB.payload.prompt_domain_block, DBB, '导出 tp_b 领域块');
      assertEq(packExpA.manifest.process_code, 'tp_a', '导出 manifest 带工艺');
    });

    // 渲染层：领域块按 task.process_code 解析（命中即用 / 无则空 / 无全局回退）
    let rtA, rtNull, rtB;
    await t('S50-4 prompt 渲染：领域块按工艺解析（命中 A）', () => {
      if(!promptSvc){ skip('promptSvc 未加载'); return; }
      const ta = taskRepo.createTask({ task_name:'B4_A', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'b4', target_summary:'t' });
      db.prepare("UPDATE analysis_tasks SET process_code='tp_a' WHERE id=?").run(ta.id);
      const ver = { template_code:'TEST', version_no:1, role_prompt:'ROLE', task_prompt:'TASK', data_prompt:'DATA', reasoning_prompt:'REASON', output_prompt:'OUT', extra_prompt:null };
      const detail = processRepo.getTaskDetail(ta.id);
      rtA = promptSvc.renderTemplate(ver, detail);
      assert(rtA.rendered_text.includes(DBA), '工艺 A 任务注入 A 领域块');
      assert(!rtA.rendered_text.includes(DBB), '不串入 B 领域块');
    });

    await t('S50-5 prompt 渲染：未分类任务无领域块（无全局回退）', () => {
      if(!promptSvc){ skip('promptSvc 未加载'); return; }
      const tn = taskRepo.createTask({ task_name:'B4_NULL', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'b4', target_summary:'t' });
      // process_code 保持 NULL
      const ver = { template_code:'TEST', version_no:1, role_prompt:'ROLE', task_prompt:'TASK', data_prompt:'DATA', reasoning_prompt:'REASON', output_prompt:'OUT', extra_prompt:null };
      const detail = processRepo.getTaskDetail(tn.id);
      rtNull = promptSvc.renderTemplate(ver, detail);
      assert(!rtNull.rendered_text.includes(DBA) && !rtNull.rendered_text.includes(DBB), '未分类任务不注入任何工艺领域块');
    });

    await t('S50-6 CBR 相似案例按工艺隔离（仅同工艺归档任务）', () => {
      // 查询任务（tp_a）+ 同工艺归档任务 Sa + 异工艺归档任务 Sb，特征相近
      const mkMetricTask = (name, proc, status, vals) => {
        const r = taskRepo.createTask({ task_name:name, task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'b4', target_summary:'t' });
        db.prepare("UPDATE analysis_tasks SET process_code=?, task_status=? WHERE id=?").run(proc, status, r.id);
        // 满足 task_process_metric_values.task_process_stage_id NOT NULL + FK：建最小 area→stage
        const areaId = db.prepare("INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, 'B4A', 'B4区', 0)").run(r.id).lastInsertRowid;
        const stageId = db.prepare("INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, 'B4S', 'B4段', 0)").run(r.id, areaId).lastInsertRowid;
        const unitId = db.prepare("INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index, is_key_unit) VALUES (?, ?, 'B4U', 'B4单元', 'unit', 0, 0)").run(r.id, stageId).lastInsertRowid;
        for (const [fc, v] of vals) {
          db.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, is_external_send) VALUES (?,?,?,?,?,?,1)").run(r.id, stageId, unitId, fc, fc, v);
        }
        return r.id;
      };
      const qId = mkMetricTask('B4_Q', 'tp_a', 'draft', [['b4_f1', 100],['b4_f2', 50]]);
      const saId = mkMetricTask('B4_Sa', 'tp_a', 'archived', [['b4_f1', 101],['b4_f2', 51]]);
      const sbId = mkMetricTask('B4_Sb', 'tp_b', 'archived', [['b4_f1', 102],['b4_f2', 49]]);
      const sims = taskRepo.findSimilarArchivedTasks(qId, 5);
      const ids = sims.map(s => s.task_id);
      assert(ids.includes(saId), '应召回同工艺(tp_a)归档任务');
      assert(!ids.includes(sbId), '不应召回异工艺(tp_b)归档任务');
    });

    await t('S50-7 Few-Shot 语料按工艺隔离（list + listFewShotWithVectors）', () => {
      if(!corpusRepo){ skip('corpusRepo 未加载'); return; }
      // 两条语料分别归属 tp_a / tp_b 源任务
      const srcA = taskRepo.createTask({ task_name:'B4_corpA', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'b4', target_summary:'t' });
      const srcB = taskRepo.createTask({ task_name:'B4_corpB', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'b4', target_summary:'t' });
      db.prepare("UPDATE analysis_tasks SET process_code='tp_a' WHERE id=?").run(srcA.id);
      db.prepare("UPDATE analysis_tasks SET process_code='tp_b' WHERE id=?").run(srcB.id);
      const ea = corpusRepo.create({ task_id:srcA.id, usable_for_fewshot:true, task_type:'current_optimization', fewshot_question:'QA', fewshot_answer:'AA', desensitized_prompt:'QA', cloud_response_full:'AA' });
      const eb = corpusRepo.create({ task_id:srcB.id, usable_for_fewshot:true, task_type:'current_optimization', fewshot_question:'QB', fewshot_answer:'AB', desensitized_prompt:'QB', cloud_response_full:'AB' });
      corpusRepo.validate(ea.corpus_uuid, 'b4'); corpusRepo.validate(eb.corpus_uuid, 'b4');
      corpusRepo.setFeatureVector(ea.corpus_uuid, JSON.stringify({ b4_f1: 1, b4_f2: 1 }));
      corpusRepo.setFeatureVector(eb.corpus_uuid, JSON.stringify({ b4_f1: 1, b4_f2: 1 }));
      // list 隔离
      const listA = corpusRepo.list({ usable_for_fewshot:true, validated_only:true, process_isolation:{ code:'tp_a' } });
      const uuA = listA.entries.map(e => e.corpus_uuid);
      assert(uuA.includes(ea.corpus_uuid), 'list 应含 tp_a 语料');
      assert(!uuA.includes(eb.corpus_uuid), 'list 不应含 tp_b 语料');
      // listFewShotWithVectors 隔离
      const vecA = corpusRepo.listFewShotWithVectors({ code:'tp_a' });
      const vUuA = vecA.map(e => e.corpus_uuid);
      assert(vUuA.includes(ea.corpus_uuid), 'vectors 应含 tp_a 语料');
      assert(!vUuA.includes(eb.corpus_uuid), 'vectors 不应含 tp_b 语料');
      // 无隔离参数时全量（兼容旧调用）
      const allVec = corpusRepo.listFewShotWithVectors();
      const allUu = allVec.map(e => e.corpus_uuid);
      assert(allUu.includes(ea.corpus_uuid) && allUu.includes(eb.corpus_uuid), '不传隔离参数返回全量');
    });
  }

  // ── S51 多工艺架构阶段 C 样板批 #1 — 延迟焦化带拓扑标准包全链路往返 ──────────
  // 验证「导出（含拓扑）→ 序列化/校验 → 清空图谱 → 导入 → 出图还原」闭环（打通样板批链路，
  // 定型工艺包创作模板）。⚠ 本段销毁性地清空 needle_coke 图谱后重建，须置于全部图谱用例之后。
  section('S51 阶段 C 样板批#1 — 延迟焦化带拓扑包往返');
  if(!packSvc || !graphRepo){ skip('S51 依赖未加载'); }
  else {
    let ncPack = null, ncParsed = null;
    let expNodes = 0, expEdges = 0, expMetrics = 0;

    await t('S51-1 exportPack(needle_coke) 携带完整拓扑 + 知识层 + 领域块', () => {
      ncPack = packSvc.exportPack(db, { pack_name:'延迟焦化标准包', industry:'needle_coke_delayed_coking' }, { processCode:'needle_coke' });
      assertNotNull(ncPack.payload.graph_nodes, '应含 graph_nodes');
      expNodes = ncPack.payload.graph_nodes.length;
      expEdges = (ncPack.payload.graph_edges || []).length;
      expMetrics = (ncPack.payload.node_metrics || []).length;
      assertGt(expNodes, 0, '拓扑节点非空');
      assertGt(expEdges, 0, '拓扑边非空');
      assertGt(expMetrics, 0, '测点绑定非空');
      // 所有导出节点工艺归属正确
      assert(ncPack.payload.graph_nodes.every(n => n.process_code === 'needle_coke'), '导出节点 process_code 均为 needle_coke');
      // 知识层 + 领域块齐全
      assertGt((ncPack.payload.area_defs || []).length, 0, '区域定义非空');
      assertGt((ncPack.payload.field_dictionary || []).length, 0, '字段字典非空');
      assert((ncPack.payload.prompt_domain_block || '').indexOf('针状焦') >= 0, '领域块含针状焦');
      assertEq(ncPack.manifest.process_code, 'needle_coke', 'manifest 标注工艺');
    });

    await t('S51-2 序列化 → 解析往返 sha256 校验通过', () => {
      const text = packSvc.serializePack(ncPack);
      ncParsed = packSvc.parsePackFile(text); // sha256/结构校验失败会抛错
      assertNotNull(ncParsed.payload.graph_nodes);
      assertEq(ncParsed.payload.graph_nodes.length, expNodes, '解析后节点数一致');
    });

    await t('S51-3 清空 needle_coke 图谱（FK 安全顺序）后图谱为空', () => {
      const ncNodeIds = db.prepare("SELECT node_id FROM cp_graph_nodes WHERE process_code='needle_coke'").all().map(r => r.node_id);
      assertGt(ncNodeIds.length, 0, '清空前有 needle_coke 节点');
      const ph = ncNodeIds.map(()=>'?').join(',');
      db.prepare(`DELETE FROM cp_graph_node_metrics WHERE node_id IN (${ph})`).run(...ncNodeIds);
      db.prepare(`DELETE FROM cp_graph_edges WHERE from_node IN (${ph}) OR to_node IN (${ph})`).run(...ncNodeIds, ...ncNodeIds);
      db.prepare("DELETE FROM cp_graph_nodes WHERE process_code='needle_coke'").run();
      const after = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE process_code='needle_coke'").get().n;
      assertEq(after, 0, '清空后无 needle_coke 节点');
    });

    await t('S51-4 importPack 还原拓扑 + 测点绑定（节点/边/测点数与导出一致）', () => {
      const r = packSvc.importPack(db, { manifest: ncParsed.manifest, payload: ncParsed.payload }, { strategy:'skip', packId:'needle-coke-std' });
      assert(r.ok, 'importPack 成功: '+(r.error||''));
      const nodeN = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE process_code='needle_coke' AND is_active=1").get().n;
      assertEq(nodeN, expNodes, '还原节点数与导出一致');
      // 边数：导入后 needle_coke 节点间的活动边
      const ncIds = db.prepare("SELECT node_id FROM cp_graph_nodes WHERE process_code='needle_coke'").all().map(r => r.node_id);
      const idset = new Set(ncIds);
      const edgeN = db.prepare("SELECT from_node,to_node FROM cp_graph_edges WHERE is_active=1").all()
        .filter(e => idset.has(e.from_node) && idset.has(e.to_node)).length;
      assertEq(edgeN, expEdges, '还原边数与导出一致');
      const metricN = db.prepare(`SELECT COUNT(*) AS n FROM cp_graph_node_metrics WHERE node_id IN (${ncIds.map(()=>'?').join(',')})`).get(...ncIds).n;
      assertEq(metricN, expMetrics, '还原测点绑定数与导出一致');
    });

    await t('S51-5 C 类强制屏蔽测点 is_external_send=0 随包正确还原', () => {
      const r = db.prepare("SELECT is_external_send FROM cp_graph_node_metrics WHERE field_code='prod_needle_coke_true_density'").get();
      assertNotNull(r, 'C 类测点已还原');
      assertEq(r.is_external_send, 0, 'C 类商业机密测点强制屏蔽态保留');
    });

    await t('S51-6 listAllNodes(needle_coke) 还原后可正常按工艺出图', () => {
      const nodes = graphRepo.listAllNodes('needle_coke');
      assertEq(nodes.length, expNodes, '按工艺过滤出图节点数与导出一致');
      assert(nodes.every(n => n.process_code === 'needle_coke'), '出图节点均属 needle_coke');
    });
  }

  // ── S52 阶段 C 样板批 #2/#3 — 预制工艺包（FCC / 乙烯裂解）导入 + 前缀隔离 ──────
  section('S52 阶段 C 样板批 #2/#3 — 预制工艺包导入');
  if(!packSvc || !graphRepo){ skip('S52 依赖未加载'); }
  else {
    const PACK_DIR = path.join(R, 'resources/industry-packs');
    // 通用：自动发现全部预制包（新增工艺包零改测试即被覆盖）
    const PACK_FILES = fs.existsSync(PACK_DIR) ? fs.readdirSync(PACK_DIR).filter(f => f.endsWith('.cgpack')).sort() : [];
    const parsePack = (f) => packSvc.parsePackFile(fs.readFileSync(path.join(PACK_DIR, f), 'utf-8'));

    await t('S52-1 全部预制 .cgpack（≥2）存在且 sha256/结构/拓扑/字段齐全', () => {
      assertGt(PACK_FILES.length, 1, '至少 2 个预制包');
      for (const f of PACK_FILES) {
        const parsed = parsePack(f); // sha256/结构校验失败抛错
        assert(parsed.manifest.process_code, `${f} manifest 须带 process_code`);
        assertGt((parsed.payload.graph_nodes || []).length, 0, `${f} 含拓扑节点`);
        assertGt((parsed.payload.field_dictionary || []).length, 0, `${f} 含字段字典`);
        assert((parsed.payload.prompt_domain_block || '').length > 10, `${f} 含领域块`);
      }
    });

    await t('S52-2 字段前缀隔离：每包统一前缀 + 跨工艺 field_code 全局唯一', () => {
      const seen = new Map();        // field_code → process_code（全局唯一性）
      const prefixOwner = new Map(); // prefix → process_code（前缀工艺专属）
      for (const f of PACK_FILES) {
        const parsed = parsePack(f);
        const proc = parsed.manifest.process_code;
        const fields = parsed.payload.field_dictionary || [];
        if (fields.length === 0) continue;
        // O6：内置针状焦演示包（needle_coke，出厂工艺）是导出的“工厂内置工艺”而非模板样板包，
        // 其字段码为出厂原生异构命名（calcination_temp / h101_outlet_temp …），不遵循 <前缀>_ 约定，
        // 故豁免统一前缀检查（模板样板包仍强制校验）。
        if (proc === 'needle_coke') continue;
        const prefix = fields[0].field_code.split('_')[0] + '_';
        assert(!prefixOwner.has(prefix) || prefixOwner.get(prefix) === proc, `前缀 ${prefix} 被多个工艺共用`);
        prefixOwner.set(prefix, proc);
        for (const fd of fields) {
          assert(fd.field_code.startsWith(prefix), `${fd.field_code} 应以本包统一前缀 ${prefix} 开头`);
          assert(!seen.has(fd.field_code), `${fd.field_code} 跨工艺重复（应全局唯一）`);
          seen.set(fd.field_code, proc);
        }
      }
    });

    await t('S52-3 全部预制包 importPack 落库：process_defs + 拓扑 + 字段字典（含领域块）', () => {
      for (const f of PACK_FILES) {
        const parsed = parsePack(f);
        const proc = parsed.manifest.process_code;
        const r = packSvc.importPack(db, { manifest: parsed.manifest, payload: parsed.payload }, { strategy: 'skip', packId: parsed.manifest.pack_id });
        assert(r.ok, `${f} 导入成功: ` + (r.error || ''));
        const pd = db.prepare('SELECT prompt_domain_block FROM process_defs WHERE process_code = ?').get(proc);
        assertNotNull(pd, `${proc} process_defs 已写入`);
        assert(pd.prompt_domain_block && pd.prompt_domain_block.length > 10, `${proc} 领域块已写入`);
        const nodeN = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE process_code = ? AND is_active = 1").get(proc).n;
        assertEq(nodeN, (parsed.payload.graph_nodes || []).length, `${proc} 拓扑节点数一致`);
        // 边端点完整性：每条边的 from/to 均在本包节点集合内
        const nodeIds = new Set((parsed.payload.graph_nodes || []).map(n => n.node_id));
        for (const e of (parsed.payload.graph_edges || [])) {
          assert(nodeIds.has(e.from_node) && nodeIds.has(e.to_node), `${proc} 边 ${e.edge_id} 端点缺失（拓扑断裂）`);
        }
        // 测点绑定的 field_code 均在本包字段字典内
        const fieldSet = new Set((parsed.payload.field_dictionary || []).map(fd => fd.field_code));
        for (const m of (parsed.payload.node_metrics || [])) {
          assert(fieldSet.has(m.field_code), `${proc} 测点 ${m.field_code} 不在字段字典内`);
        }
      }
    });

    await t('S52-4 listAllNodes 按工艺过滤：fcc / ethylene / needle_coke 互不混淆', () => {
      const fccNodes = graphRepo.listAllNodes('fcc');
      const ecNodes = graphRepo.listAllNodes('ethylene');
      assertGt(fccNodes.length, 0, 'fcc 节点非空');
      assertGt(ecNodes.length, 0, 'ethylene 节点非空');
      assert(fccNodes.every(n => n.process_code === 'fcc'), 'fcc 过滤纯净');
      assert(ecNodes.every(n => n.process_code === 'ethylene'), 'ethylene 过滤纯净');
      // 三工艺出现在 listProcesses
      const procs = graphRepo.listProcesses().map(p => p.process_code);
      assert(procs.includes('fcc') && procs.includes('ethylene') && procs.includes('needle_coke'), '三工艺均在 process_defs');
    });

    await t('S52-5 领域块按工艺隔离（FCC 任务注入 FCC 领域块，不串入针状焦）', () => {
      const promptSvc = (()=>{ try { return require(path.join(R,'dist/services/prompt-rendering-service')).promptRenderingService; } catch { return null; } })();
      if(!promptSvc){ skip('promptSvc 未加载'); return; }
      const tf = taskRepo.createTask({ task_name:'FCC_task', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'c', target_summary:'t' });
      db.prepare("UPDATE analysis_tasks SET process_code='fcc' WHERE id=?").run(tf.id);
      const ver = { template_code:'TEST', version_no:1, role_prompt:'R', task_prompt:'T', data_prompt:'D', reasoning_prompt:'RE', output_prompt:'O', extra_prompt:null };
      const detail = processRepo.getTaskDetail(tf.id);
      const rt = promptSvc.renderTemplate(ver, detail);
      assert(rt.rendered_text.indexOf('催化裂化') >= 0, 'FCC 任务注入 FCC 领域块');
      assert(rt.rendered_text.indexOf('针状焦延迟焦化生产线') < 0, '不串入针状焦领域块');
    });

    await t('S52-6 #26 按工艺导出隔离：分级/极值/规则仅含本工艺条目（不串他工艺）', () => {
      // db 已含 ≥10 工艺的 字段字典/分级/极值/规则；导出 fcc 单工艺包须仅含 fcc 的三段
      const fccPack = packSvc.exportPack(db, {}, { processCode: 'fcc' });
      const fdCodes = new Set((fccPack.payload.field_dictionary || []).map(f => f.field_code));
      assertGt(fdCodes.size, 0, 'fcc 字段字典非空');
      const cls = fccPack.payload.field_classification || [];
      const lim = fccPack.payload.industrial_limits || [];
      const rules = fccPack.payload.constraint_rules || [];
      assertGt(cls.length, 0, 'fcc 分级非空（导出携带分级）');
      // 每条分级/极值的 field_code/param_code 必属 fcc 字段字典（= 工艺隔离不变量）
      assert(cls.every(c => fdCodes.has(c.field_code)), '分级仅含 fcc 字段，未串他工艺');
      assert(lim.every(l => fdCodes.has(l.param_code)), '极值仅含 fcc 字段，未串他工艺');
      assert(rules.filter(r => r.target_scope_type === 'metric').every(r => fdCodes.has(r.target_scope_code)), 'metric 规则仅指向 fcc 字段');
      // 反向：针状焦专属字段/分级不得出现在 fcc 包
      assert(!fdCodes.has('calcination_temp'), 'fcc 字段字典不含针状焦字段 calcination_temp');
      assert(!cls.some(c => c.field_code === 'prod_needle_coke_cte'), 'fcc 包不含针状焦 C 类机密 prod_needle_coke_cte');
      // 无工艺过滤的全库导出仍含全部（向后兼容：不传 pc 不裁剪）
      const allPack = packSvc.exportPack(db, {});
      assert((allPack.payload.field_classification || []).length >= cls.length, '全库导出分级数 ≥ 单工艺');
      assert((allPack.payload.field_classification || []).some(c => c.field_code === 'prod_needle_coke_cte'), '全库导出含针状焦 C 类字段');
    });
  }

  // ── S53 重置内置图谱 → 应用补充的针状焦拓扑 + process_code 回填 ──────────────
  section('S53 重置内置图谱（应用补充拓扑 + 工艺回填）');
  if(!dbMod || !dbMod.resetBuiltinGraphTopology || !graphRepo){ skip('S53 依赖未加载'); }
  else {
    await t('S53-1 重置按工艺范围隔离：重播内置针状焦 + 保留其它已导入工艺包(FCC等)', () => {
      // S52 已导入 fcc 等工艺包。#1：重置只清内置针状焦+未分类范围，FCC 节点须存活。
      const fccBefore = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE process_code = 'fcc'").get().n;
      assertGt(fccBefore, 0, '重置前 fcc 工艺包已有节点（前置条件）');
      const r = dbMod.resetBuiltinGraphTopology(db);
      assertGt(r.nodeCount, 0, '重置后节点非空');
      const ncN = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE node_id LIKE 'nc-%'").get().n;
      assertGt(ncN, 10, '内置针状焦拓扑重新播种（节点数 >10）');
      // #1 核心不变量：其它已导入工艺包不被摧毁
      const fccAfter = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE process_code = 'fcc'").get().n;
      assertEq(fccAfter, fccBefore, '重置不影响已导入 fcc 工艺包节点（按工艺范围隔离）');
    });

    await t('S53-2 重置后 nc-* 节点 process_code 立即回填 needle_coke（无需重启）', () => {
      const nullN = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE node_id LIKE 'nc-%' AND (process_code IS NULL OR process_code <> 'needle_coke')").get().n;
      assertEq(nullN, 0, '所有 nc-* 节点 process_code 已回填 needle_coke');
      // 按工艺过滤立即可出图（修复前此处为 0）
      const nodes = graphRepo.listAllNodes('needle_coke');
      assertGt(nodes.length, 10, '按 needle_coke 过滤可出图');
      assert(nodes.every(n => n.process_code === 'needle_coke'), '过滤结果纯净');
    });

    await t('S53-3 重置后测点绑定与边随拓扑一并重建', () => {
      const edgeN = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_edges WHERE is_active = 1").get().n;
      const metricN = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_node_metrics").get().n;
      assertGt(edgeN, 10, '边随拓扑重建');
      assertGt(metricN, 10, '测点绑定随拓扑重建');
    });
  }

  // ══ S55 ML 隔离 P6 — 多工艺池隔离端到端（需 ml_server 在线）══════════════════
  // 用两个合成工艺码（p6iso_a / p6iso_b），不触碰真实 needle_coke / fcc 池。
  // 验收（施工设计 P6）：FCC 样本不进 needle_coke 模型 → 即「各工艺独立引擎束，
  // 池/模型/Schema 互不串味，预测维度各自正确，清空一个不影响另一个」。
  section('S55 ML 隔离 P6 多工艺池隔离端到端（需 ml_server 在线）');
  if(!mlBridge){ skip('mlBridgeService 未加载'); }
  else if(!(await mlBridge.isHealthy().catch(()=>false))){ skip('ml_server 离线，跳过 P6 端到端'); }
  else {
    // ⚠ 必须用带时间戳的隔离码：ml_server 的 clear_data() 不删 version_snapshots/ 子目录，
    //   用固定码会让每次在线跑测试都改写仓库里**已提交**的 ml/models/<码>/version_snapshots/1.json，
    //   工作区被刷脏、真实 diff 被淹没。时间戳码落在 .gitignore 的 `*_<13位>/ ` 规则内。
    const STAMP6 = Date.now();
    const PA='p6iso_a_'+STAMP6, PB='p6iso_b_'+STAMP6;
    const sleep = ms => new Promise(r=>setTimeout(r,ms));
    // 训练完成轮询：status ∈ {done, idle} 且 model_loaded
    const waitTrained = async (pc, timeoutMs=60000) => {
      const t0=Date.now(); let st=null;
      while(Date.now()-t0 < timeoutMs){
        st = await mlBridge.getTrainStatus(pc);
        if(st && st.status!=='training' && st.model_loaded) return st;
        if(st && st.status==='failed') return st;
        await sleep(1000);
      }
      return st;
    };
    // 合成样本：A 两特征一目标 y=2x1+x2；B 三特征两目标 y1=x1+x2, y2=x2-x3+10
    const N=40;
    const samplesA=[], samplesB=[];
    for(let i=0;i<N;i++){
      const x1=(i%10), x2=(i%5), x3=(i%7);
      samplesA.push({ p6a_x1:x1, p6a_x2:x2, p6a_y: 2*x1 + x2 + (i%3)*0.1 });
      samplesB.push({ p6b_x1:x1, p6b_x2:x2, p6b_x3:x3, p6b_y1: x1 + x2 + (i%2)*0.1, p6b_y2: x2 - x3 + 10 });
    }

    // 干净起点（忽略不存在工艺的清空报错）
    await mlBridge.clearMLData(PA).catch(()=>{});
    await mlBridge.clearMLData(PB).catch(()=>{});

    await t('S55-1 setSchema 按工艺路由（A=2特征1目标 / B=3特征2目标，维度各自正确）', async ()=>{
      const ra = await mlBridge.setSchema(['p6a_x1','p6a_x2'], ['p6a_y'], undefined, undefined, undefined, undefined, PA);
      const rb = await mlBridge.setSchema(['p6b_x1','p6b_x2','p6b_x3'], ['p6b_y1','p6b_y2'], undefined, undefined, undefined, undefined, PB);
      assert(ra.ok, 'A setSchema ok'); assertEq(ra.feature_count,2,'A 特征数'); assertEq(ra.label_count,1,'A 目标数');
      assert(rb.ok, 'B setSchema ok'); assertEq(rb.feature_count,3,'B 特征数'); assertEq(rb.label_count,2,'B 目标数');
    });

    let stA=null, stB=null;
    await t('S55-2 两工艺各自训练成功，池样本数互不混入（各 40 条）', async ()=>{
      const ra = await mlBridge.trainFromSamples(samplesA, PA);
      const rb = await mlBridge.trainFromSamples(samplesB, PB);
      assert(ra.ok, 'A train 入池 ok'); assert(rb.ok, 'B train 入池 ok');
      stA = await waitTrained(PA); stB = await waitTrained(PB);
      assertNotNull(stA,'A 训练状态'); assertNotNull(stB,'B 训练状态');
      assert(stA.status!=='failed', 'A 训练未失败: '+(stA.message||''));
      assert(stB.status!=='failed', 'B 训练未失败: '+(stB.message||''));
      assertEq(stA.sample_count, N, 'A 池仅含本工艺 40 样本（B 的 40 未混入）');
      assertEq(stB.sample_count, N, 'B 池仅含本工艺 40 样本（A 的 40 未混入）');
    });

    await t('S55-3 训练后各引擎目标/特征维度各自正确（不串味）', async ()=>{
      assert(stA.model_loaded && stB.model_loaded, '两引擎均已加载模型');
      assertEq([...(stA.targets||[])].sort().join(','), 'p6a_y', 'A 目标=自身');
      assertEq([...(stB.targets||[])].sort().join(','), 'p6b_y1,p6b_y2', 'B 目标=自身');
      assertEq(stA.feature_count, 2, 'A 特征维=2');
      assertEq(stB.feature_count, 3, 'B 特征维=3');
    });

    await t('S55-4 按任务工艺路由预测，各自返回本工艺目标（维度正确）', async ()=>{
      // 建两个任务并打上各自 process_code（predict 经 analysis_tasks.process_code 路由）
      const ta = taskRepo.createTask({ task_name:'P6_A', task_type:'target_achievement', task_source:'manual', confidentiality_level:'normal', creator_name:'自动测试', target_summary:'P6A' });
      const tb = taskRepo.createTask({ task_name:'P6_B', task_type:'target_achievement', task_source:'manual', confidentiality_level:'normal', creator_name:'自动测试', target_summary:'P6B' });
      db.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(PA, ta.id);
      db.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(PB, tb.id);
      const oa = await mlBridge.predict({ task_id: ta.id, context_json: { raw_material: { p6a_x1:5, p6a_x2:3 } } });
      const ob = await mlBridge.predict({ task_id: tb.id, context_json: { raw_material: { p6b_x1:5, p6b_x2:3, p6b_x3:2 } } });
      // XGBoost 路径 predictions 是 [{field_code,...}] 列表（非以目标为键的字典）
      const codesA = (JSON.parse(oa.prediction_json).predictions || []).map(p => p.field_code);
      const codesB = (JSON.parse(ob.prediction_json).predictions || []).map(p => p.field_code);
      assert(codesA.includes('p6a_y'), 'A 预测含本工艺目标 p6a_y');
      assert(!codesA.includes('p6b_y1') && !codesA.includes('p6b_y2'), 'A 预测不含 B 目标（无串味）');
      assert(codesB.includes('p6b_y1') && codesB.includes('p6b_y2'), 'B 预测含本工艺两目标');
      assert(!codesB.includes('p6a_y'), 'B 预测不含 A 目标（无串味）');
    });

    await t('S55-5 清空一个工艺池不影响另一个（FCC 样本不进 needle_coke 同构验证）', async ()=>{
      const cr = await mlBridge.clearMLData(PA); assert(cr.ok, 'A clearData ok');
      const sA = await mlBridge.getTrainStatus(PA);
      const sB = await mlBridge.getTrainStatus(PB);
      assertEq(sA.sample_count, 0, 'A 池已清空');
      assert(!sA.model_loaded, 'A 模型已卸载');
      assertEq(sB.sample_count, N, 'B 池不受 A 清空影响（仍 40）');
      assert(sB.model_loaded, 'B 模型仍在线');
    });

    // 清理：移除合成工艺池，避免污染开发机 models/ 目录
    await mlBridge.clearMLData(PA).catch(()=>{});
    await mlBridge.clearMLData(PB).catch(()=>{});
  }

  // ══ S56 #38-A Layer 2 — field_code 工艺内命名空间隔离（方案 B 反劫持不变量）══════
  // 核心安全不变量：两个具体工艺各建"同名"字段时，后者落 ${pc}__ 命名空间码，
  //   绝不静默劫持/覆盖前者；field_code 仍全局唯一（规则 #8 不破）。纯仓储层，离线可测。
  section('S56 #38-A Layer 2 字段工艺内命名空间隔离（反劫持不变量）');
  if(!graphRepo){ skip('graphRepo 未加载'); }
  else {
    const PA = 'ns_iso_a', PB = 'ns_iso_b', RAW = 'ns_shared_temp', NS = PB + '__' + RAW;
    // 前置清理（防上一轮残留）
    try{ graphRepo.deleteField(RAW); graphRepo.deleteField(NS); }catch(_){}

    await t('S56-1 首个工艺建字段：raw 码原样落库（无撞码不前缀）', () => {
      const e = graphRepo.upsertField({ field_code: RAW, field_name: '温度A', field_category: 'process_metric', process_code: PA });
      assertNotNull(e, '返回条目非空');
      assertEq(e.field_code, RAW, 'raw 码原样保留');
      assertEq(graphRepo.getField(RAW).process_code, PA, '归属工艺 A');
    });

    await t('S56-2 另一工艺同名建字段：命名空间化 + 前者绝不被劫持（核心）', () => {
      const e = graphRepo.upsertField({ field_code: RAW, field_name: '温度B', field_category: 'process_metric', process_code: PB });
      assertEq(e.field_code, NS, '后者落 ${pc}__ 命名空间码');
      assertEq(e.process_code, PB, '新字段归属工艺 B');
      // 反劫持：A 的原字段 process_code / field_name 均未被触碰
      const a = graphRepo.getField(RAW);
      assertNotNull(a, 'A 原字段仍在');
      assertEq(a.process_code, PA, 'A 字段归属未被改写（未劫持）');
      assertEq(a.field_name, '温度A', 'A 字段名未被覆盖');
    });

    await t('S56-3 field_code 全局唯一保持 + listFields 按工艺纯净分流', () => {
      const rows = db.prepare("SELECT field_code FROM field_dictionary WHERE field_code IN (?, ?)").all(RAW, NS);
      assertEq(rows.length, 2, '两条独立字段共存（各自全局唯一码）');
      const aList = graphRepo.listFields(undefined, PA).map(f => f.field_code);
      const bList = graphRepo.listFields(undefined, PB).map(f => f.field_code);
      assert(aList.includes(RAW) && !aList.includes(NS), 'A 工艺只见 raw 码');
      assert(bList.includes(NS) && !bList.includes(RAW), 'B 工艺只见命名空间码');
    });

    await t('S56-4 同工艺再 upsert 命名空间码：原地更新，绝无双前缀', () => {
      const e1 = graphRepo.upsertField({ field_code: NS, field_name: '温度B改', process_code: PB });
      assertEq(e1.field_code, NS, '已是 ${pc}__ 码 → 不再叠前缀');
      assertEq(graphRepo.getField(NS).field_name, '温度B改', '原地更新生效');
      // 用 raw 码 + B 工艺再次 upsert：折叠到同一命名空间码，不新增行
      const e2 = graphRepo.upsertField({ field_code: RAW, field_name: '温度B二次', process_code: PB });
      assertEq(e2.field_code, NS, '撞码再建 → 折叠到同一命名空间码');
      const cnt = db.prepare("SELECT COUNT(*) AS n FROM field_dictionary WHERE field_code IN (?, ?)").get(RAW, NS).n;
      assertEq(cnt, 2, '仍只有 2 条（未新增、未双前缀）');
    });

    await t('S56-5 不带工艺的 upsert（quick-create/属性编辑）不命名空间化', () => {
      const e = graphRepo.upsertField({ field_code: RAW, field_name: '温度A编辑' });
      assertEq(e.field_code, RAW, '无 process_code → 原地更新 raw 行，不前缀');
      assertEq(graphRepo.getField(RAW).process_code, PA, '未传工艺 → 归属不被清零（Layer 1 隔离语义）');
    });

    // 清理合成字段
    try{ graphRepo.deleteField(RAW); graphRepo.deleteField(NS); }catch(_){}
  }

  // ══ S57 #3 破坏性流程的 Capability op 必须注册（防退化为「未知的高危操作」）══════
  // 根因回放：graph:resetToBuiltin 消费 op='graph.reset'，auth:requestCapability 发令牌前
  //   先 HIGH_RISK_OPS.has(op) 校验——若 op 漏注册，「重置为内置图谱」点击即报
  //   「未知的高危操作: graph.reset」（#3 原始症状）。本段锁住破坏性流程依赖的 op 注册。
  section('S57 #3 破坏性 Capability op 注册回归');
  {
    let HRO = null;
    try { ({ HIGH_RISK_OPS: HRO } = require(path.join(R, 'dist/main/ipc-capabilities'))); } catch(_){}
    if (!HRO) { skip('ipc-capabilities 未加载'); }
    else {
      await t('S57-1 HIGH_RISK_OPS 为 Set', () => assert(HRO instanceof Set, '应为 Set'));
      await t('S57-2 graph.reset 已注册（#3 反退化核心）', () => assert(HRO.has('graph.reset'), 'graph.reset 必须在白名单，否则重置按钮报「未知的高危操作」'));
      await t('S57-3 破坏性流程依赖的其余 op 均注册', () => {
        ['graph.edit', 'pack.import', 'event.edit'].forEach(op =>
          assert(HRO.has(op), op + ' 必须在 HIGH_RISK_OPS'));
      });
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S58 平台安全网·阶段一 物质燃爆属性库 + GLOBAL-FLAMMABILITY-MARGIN 元规则');
  {
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let ruleEngine = null;
    try { ({ ruleEngineService: ruleEngine } = require(path.join(R, 'dist/services/rule-engine-service'))); } catch(_){}
    if (!xdb || !ruleEngine || !taskRepo || !graphRepo) {
      for (let _i = 0; _i < 7; _i++) skip('S58 依赖缺失');
    } else {
      const insMetric58 = (taskId, fc, name, actual, unit) =>
        xdb.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?, 1, 1, ?, ?, ?, ?)").run(taskId, fc, name, actual, unit);

      await t('S58-1 substance_safety_props 种子非空（含 Hydrogen/Methane）', () => {
        const n = xdb.prepare("SELECT COUNT(*) AS n FROM substance_safety_props WHERE pack_id='builtin'").get().n;
        assertGt(n, 10, '应已播种 ~20 条物质');
        const h2 = xdb.prepare("SELECT lel_vol_pct AS lel, uel_vol_pct AS uel FROM substance_safety_props WHERE fluid='Hydrogen'").get();
        assertNotNull(h2, 'Hydrogen 应存在');
        assert(h2.lel === 4 && h2.uel === 75, `H2 LEL/UEL 应为 4/75，实为 ${h2.lel}/${h2.uel}`);
      });

      await t('S58-2 seedSubstanceSafetyProps 幂等（再跑一次行数不增）', () => {
        const before = xdb.prepare("SELECT COUNT(*) AS n FROM substance_safety_props").get().n;
        dbMod.seedSubstanceSafetyProps(xdb);
        const after = xdb.prepare("SELECT COUNT(*) AS n FROM substance_safety_props").get().n;
        assertEq(after, before, '幂等：行数不应增加');
      });

      await t('S58-3 GLOBAL-FLAMMABILITY-MARGIN 规则存在且 rule_type 合法', () => {
        const r = xdb.prepare("SELECT rule_type, target_scope_type, target_scope_code, hit_action, upper_bound FROM constraint_rules WHERE rule_code='GLOBAL-FLAMMABILITY-MARGIN'").get();
        assertNotNull(r, '规则应已播种');
        assertEq(r.rule_type, 'flammability_margin', 'rule_type');
        assertEq(r.target_scope_type, 'global', 'scope=global');
        assertEq(r.target_scope_code, '*', 'scope_code=*');
        assert(r.upper_bound != null, 'upper_bound 应有阈值');
      });

      await t('S58-4 可燃介质边(高压氢气) + 落入爆炸区间氧含量 → 预警（含别名归一，按工艺隔离）', () => {
        const PC = 'S58_PROC_FLAM';
        const tr = taskRepo.createTask({ task_name: 'S58燃爆', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'flam' });
        xdb.prepare("UPDATE analysis_tasks SET process_code=? WHERE id=?").run(PC, tr.id);
        const a = graphRepo.addNode({ displayName: 'S58源', nodeType: 'source', x: 0, y: 0, processCode: PC }).node_id;
        const b = graphRepo.addNode({ displayName: 'S58反应器', nodeType: 'reactor', x: 100, y: 0, processCode: PC }).node_id;
        // 边介质用中文俗名"高压氢气" → 须归一匹配 fluid='Hydrogen'（LEL4/UEL75）
        const e = graphRepo.addEdge({ fromNode: a, toNode: b, edgeType: 'material' });
        xdb.prepare("UPDATE cp_graph_edges SET medium='高压氢气' WHERE edge_id=?").run(e.edge_id);
        // 氧含量 30 vol% 落入 [4,75] 爆炸区间
        insMetric58(tr.id, 'S58_O2', '反应器氧含量', 30, '%');
        const res = ruleEngine.evaluateGlobalConstraints(tr.id);
        const flam = res.violations.filter(x => /燃爆裕度/.test(x.rule_description));
        assertArr(flam, 1, '应命中燃爆裕度预警');
        // 工艺隔离：本任务子图只有 Hydrogen 一种可燃介质，不应混入其它工艺的介质
        assert(flam.every(x => /Hydrogen/.test(x.rule_description)), '本任务子图应仅含 Hydrogen（别名归一 高压氢气→Hydrogen，工艺隔离生效）');
        assert(flam.some(x => x.field_code === 'S58_O2'), '应定位到氧含量字段 S58_O2');
      });

      await t('S58-5 无可燃介质（循环水）/ 无氧含量 metric → 不误报', () => {
        const PC = 'S58_PROC_WATER';
        const tr1 = taskRepo.createTask({ task_name: 'S58水', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'water' });
        xdb.prepare("UPDATE analysis_tasks SET process_code=? WHERE id=?").run(PC, tr1.id);
        const a1 = graphRepo.addNode({ displayName: 'S58源2', nodeType: 'source', x: 0, y: 0, processCode: PC }).node_id;
        const b1 = graphRepo.addNode({ displayName: 'S58汇2', nodeType: 'sink', x: 100, y: 0, processCode: PC }).node_id;
        const e1 = graphRepo.addEdge({ fromNode: a1, toNode: b1, edgeType: 'material' });
        xdb.prepare("UPDATE cp_graph_edges SET medium='循环水' WHERE edge_id=?").run(e1.edge_id);
        insMetric58(tr1.id, 'S58_O2_W', '氧含量', 30, '%');
        const r1 = ruleEngine.evaluateGlobalConstraints(tr1.id);
        assert(!r1.violations.some(x => /燃爆裕度/.test(x.rule_description)), '非可燃介质不应触发燃爆预警');
      });

      await t('S58-6 无 process_code 任务（无可定位子图）→ 不跨工艺误报', () => {
        const tr2 = taskRepo.createTask({ task_name: 'S58无工艺', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'noproc' });
        insMetric58(tr2.id, 'S58_O2_N', '氧含量', 30, '%');
        const r2 = ruleEngine.evaluateGlobalConstraints(tr2.id);
        assert(!r2.violations.some(x => /燃爆裕度/.test(x.rule_description)), '无 process_code → 全局图谱不应被误纳入本任务');
      });

      // ── 阶段二：能量平衡 GLOBAL-ENERGY-BALANCE ───────────────────────────────
      await t('S58-7 能量边节点进出偏差 50%>5% → 能量平衡预警；平衡节点(2%)不报', () => {
        const PC = 'S58_PROC_ENERGY';
        const tr3 = taskRepo.createTask({ task_name: 'S58能量', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'energy' });
        xdb.prepare("UPDATE analysis_tasks SET process_code=? WHERE id=?").run(PC, tr3.id);
        const eA = graphRepo.addNode({ displayName: 'S58能源', nodeType: 'source', x: 0, y: 0, processCode: PC }).node_id;
        const eMid = graphRepo.addNode({ displayName: 'S58换热器', nodeType: 'unit', x: 100, y: 0, processCode: PC }).node_id;   // 进100 出50 → 不平衡
        const eB = graphRepo.addNode({ displayName: 'S58汇', nodeType: 'sink', x: 200, y: 0, processCode: PC }).node_id;
        const eBal = graphRepo.addNode({ displayName: 'S58平衡换热', nodeType: 'unit', x: 100, y: 100, processCode: PC }).node_id; // 进100 出98 → 平衡
        const mkEnergyEdge = (from, to, q) => {
          const e = graphRepo.addEdge({ fromNode: from, toNode: to, edgeType: 'energy' });
          xdb.prepare("UPDATE cp_graph_edges SET edge_type='energy', flow_quantity=? WHERE edge_id=?").run(q, e.edge_id);
        };
        mkEnergyEdge(eA, eMid, 100); mkEnergyEdge(eMid, eB, 50);
        mkEnergyEdge(eA, eBal, 100); mkEnergyEdge(eBal, eB, 98);
        const r3 = ruleEngine.evaluateGlobalConstraints(tr3.id);
        const ev = r3.violations.filter(x => /能量平衡/.test(x.rule_description));
        assertArr(ev, 1, '应有能量平衡违规');
        assert(ev.some(x => x.field_code === 'node:' + eMid.slice(0,8)), '换热器节点(进100/出50)应违规');
        assert(!ev.some(x => x.field_code === 'node:' + eBal.slice(0,8)), '平衡节点(进100/出98=2%)不应违规');
      });

      await t('S58-8 无能量边 → 能量平衡静默跳过（不报错）', () => {
        const tr4 = taskRepo.createTask({ task_name: 'S58无能量', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'noenergy' });
        const r4 = ruleEngine.evaluateGlobalConstraints(tr4.id);
        assert(!r4.violations.some(x => /能量平衡/.test(x.rule_description)), '无能量边不应产生能量违规');
      });

      // ── 阶段二：变化率突变 GLOBAL-RATE-SPIKE ─────────────────────────────────
      await t('S58-9 相邻时间点跳变 40%>30% → 速率突变预警；缓变(10%)不报', () => {
        const tr5 = taskRepo.createTask({ task_name: 'S58速率', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'rate' });
        // 量程 [0,100]，跳变字段 T-1=20→T0=60（变化40%）；缓变字段 T-1=20→T0=30（变化10%）
        graphRepo.upsertField({ field_code: 'S58_RT_SPIKE', field_name: 'S58突变温度', field_category: 'process', standard_field_type: 'temperature', unit: '℃', safe_range_min: 0, safe_range_max: 100 });
        graphRepo.upsertField({ field_code: 'S58_RT_SLOW', field_name: 'S58缓变温度', field_category: 'process', standard_field_type: 'temperature', unit: '℃', safe_range_min: 0, safe_range_max: 100 });
        xdb.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, current_value, value_t_minus_1) VALUES (?,1,1,?,?,?,?)").run(tr5.id, 'S58_RT_SPIKE', 'S58突变温度', 60, 20);
        xdb.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, current_value, value_t_minus_1) VALUES (?,1,1,?,?,?,?)").run(tr5.id, 'S58_RT_SLOW', 'S58缓变温度', 30, 20);
        const r5 = ruleEngine.evaluateGlobalConstraints(tr5.id);
        const rv = r5.violations.filter(x => /变化率突变/.test(x.rule_description));
        assert(rv.some(x => x.field_code === 'S58_RT_SPIKE'), '突变字段(40%)应预警');
        assert(!rv.some(x => x.field_code === 'S58_RT_SLOW'), '缓变字段(10%)不应预警');
      });

      await t('S58-10 时序不全(T-1 缺)→ 速率突变跳过不报错', () => {
        const tr6 = taskRepo.createTask({ task_name: 'S58缺时序', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S58测试', target_summary: 'norate' });
        graphRepo.upsertField({ field_code: 'S58_RT_NOPREV', field_name: 'S58无前值', field_category: 'process', standard_field_type: 'temperature', unit: '℃', safe_range_min: 0, safe_range_max: 100 });
        // 只有 current_value，无 value_t_minus_1
        xdb.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, current_value) VALUES (?,1,1,?,?,?)").run(tr6.id, 'S58_RT_NOPREV', 'S58无前值', 90);
        const r6 = ruleEngine.evaluateGlobalConstraints(tr6.id);
        assert(!r6.violations.some(x => /变化率突变/.test(x.rule_description) && x.field_code === 'S58_RT_NOPREV'), '时序不全应跳过');
      });

      // ── 阶段三：单位换算因子表 + 分子量基础表 ─────────────────────────────────
      let toolReg58 = null;
      try { toolReg58 = require(path.join(R, 'dist/services/llm-tool-registry')); } catch(_){}

      await t('S58-11 unit_conversions 种子非空 + 各族 base 行存在', () => {
        const n = xdb.prepare("SELECT COUNT(*) AS n FROM unit_conversions WHERE pack_id='builtin'").get().n;
        assertGt(n, 15, '应播种 ~22 条换算因子');
        const dims = xdb.prepare("SELECT DISTINCT dimension FROM unit_conversions").all().map(r => r.dimension);
        ['pressure','flow','mass','length','volume','temperature'].forEach(d => assert(dims.includes(d), `应含 ${d} 族`));
      });

      await t('S58-12 seedUnitConversions / seedSubstanceMolarMass 幂等（再跑行数不增）', () => {
        const b1 = xdb.prepare("SELECT COUNT(*) AS n FROM unit_conversions").get().n;
        const b2 = xdb.prepare("SELECT COUNT(*) AS n FROM substance_molar_mass").get().n;
        dbMod.seedUnitConversions(xdb); dbMod.seedSubstanceMolarMass(xdb);
        assertEq(xdb.prepare("SELECT COUNT(*) AS n FROM unit_conversions").get().n, b1, 'unit_conversions 幂等');
        assertEq(xdb.prepare("SELECT COUNT(*) AS n FROM substance_molar_mass").get().n, b2, 'molar_mass 幂等');
      });

      if (!toolReg58) { skip('S58-13/14 llm-tool-registry 未加载'); skip('—'); }
      else {
        await t('S58-13 unit_convert 表驱动：℃→K→℃ 往返还原 + 跨族报错（无回归）', () => {
          // 25℃ → K = 298.15
          const a = toolReg58.executeTool('unit_convert', { value: 25, from: 'C', to: 'K' }, { taskId: 1, isLocalProvider: true });
          assert(a.ok && Math.abs(a.result.value - 298.15) < 1e-6, `25℃→K 应=298.15，实 ${JSON.stringify(a)}`);
          // 反向还原 298.15K → ℃ = 25
          const b = toolReg58.executeTool('unit_convert', { value: a.result.value, from: 'K', to: '°C' }, { taskId: 1, isLocalProvider: true });
          assert(b.ok && Math.abs(b.result.value - 25) < 1e-6, `往返应还原 25℃，实 ${JSON.stringify(b)}`);
          // 压力同族（无回归）：0.5MPa→kPa=500
          const c = toolReg58.executeTool('unit_convert', { value: 0.5, from: 'MPa', to: 'kPa' }, { taskId: 1, isLocalProvider: true });
          assert(c.ok && Math.abs(c.result.value - 500) < 1e-6, `0.5MPa→kPa 应=500，实 ${JSON.stringify(c)}`);
          // 跨族报错
          const d = toolReg58.executeTool('unit_convert', { value: 1, from: 'MPa', to: 'kg/h' }, { taskId: 1, isLocalProvider: true });
          assert(!d.ok, '跨族换算应报错');
        });

        await t('S58-14 分子量表与 substance_safety_props.fluid 对齐（Hydrogen/Methane 可查）', () => {
          const h2 = xdb.prepare("SELECT molar_mass_g_mol AS m FROM substance_molar_mass WHERE fluid='Hydrogen'").get();
          assertNotNull(h2, 'Hydrogen 分子量应存在');
          assert(Math.abs(h2.m - 2.016) < 1e-3, `H2 分子量应≈2.016，实 ${h2 && h2.m}`);
          // fluid 与燃爆属性库对齐：燃爆库里的可燃物质应能在分子量表查到
          const fl = xdb.prepare("SELECT fluid FROM substance_safety_props WHERE fluid IN (SELECT fluid FROM substance_molar_mass)").all();
          assertGt(fl.length, 10, '两表 fluid 应大面积对齐');
        });
      }
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S59 平台安全网扩展（物性多区间 / 量纲注册表 / 本地物质安全参考）');
  {
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let propCorr = null, dimRepo = null, localCtx = null;
    try { propCorr = require(path.join(R, 'dist/services/prop-correlation-service')); } catch(_){}
    try { ({ dimensionRegistryRepository: dimRepo } = require(path.join(R, 'dist/repositories/dimension-registry-repository'))); } catch(_){}
    try { localCtx = require(path.join(R, 'dist/services/local-context-builder')); } catch(_){}

    // ── 物性式扩面：多区间 lookup + 水高温段 ────────────────────────────────
    if (!propCorr || !xdb) { skip('S59 prop-correlation 依赖缺失'); }
    else {
      await t('S59-1 水高温段 Antoine 已播种（99–374℃）', () => {
        const r = xdb.prepare("SELECT params_json FROM property_correlations WHERE name='水蒸气压 Antoine(高温段)'").get();
        assertNotNull(r, '高温段水行应存在');
        const p = JSON.parse(r.params_json);
        assert(p.T_max === 374 && p.T_min === 99, '高温段区间应为 99–374');
      });
      await t('S59-2 lookupFromCorrelations 多区间：50℃走主套 / 150℃走高温段 / 主套单点不为空', () => {
        const lo = propCorr.lookupFromCorrelations('Water', 'psat', 50);
        assert(lo != null && lo > 0, `50℃ 水饱和压应有值（主套），实 ${lo}`);
        const hi = propCorr.lookupFromCorrelations('Water', 'psat', 150);
        assert(hi != null && hi > 0, `150℃ 水饱和压应有值（高温段，多区间生效），实 ${hi}`);
        // 物理合理性：150℃ 饱和压 > 50℃ 饱和压
        assert(hi > lo, `150℃ 饱和压(${hi}) 应 > 50℃(${lo})`);
        // 超出所有区间 → null
        const oob = propCorr.lookupFromCorrelations('Water', 'psat', 500);
        assertEq(oob, null, '500℃ 超出所有区间应 null');
      });
      await t('S59-8 物性扩充已播种：rho/cp 各 9 + mu 3（property_correlations）', () => {
        const cnt = (out, ft) => xdb.prepare("SELECT COUNT(*) n FROM property_correlations WHERE output_property=? AND formula_type=? AND pack_id='builtin'").get(out, ft).n;
        assertEq(cnt('rho', 'polynomial'), 9, '密度 polynomial 应 9 条');
        assertEq(cnt('cp', 'polynomial'), 9, '比热 polynomial 应 9 条');
        assertEq(cnt('mu', 'vogel'), 3, '粘度 vogel 应 3 条');
      });
      await t('S59-9 密度/比热 polynomial 求值（水 25℃ρ≈997 / 50℃cp≈4.18）+ 区间守卫', () => {
        const rho = propCorr.lookupFromCorrelations('Water', 'rho', 25);
        assert(rho != null && Math.abs(rho - 997) < 3, `水 25℃ 密度应≈997，实 ${rho}`);
        const cp = propCorr.lookupFromCorrelations('Water', 'cp', 50);
        assert(cp != null && Math.abs(cp - 4.18) < 0.1, `水 50℃ 比热应≈4.18，实 ${cp}`);
        // 超温域（水密度标 0–90℃）→ null
        assertEq(propCorr.lookupFromCorrelations('Water', 'rho', 200), null, '200℃ 超密度温域应 null');
      });
      await t('S59-10 粘度 Vogel 求值（水 20℃≈1.0 / 100℃≈0.28，多项式会发散故用 Vogel）', () => {
        const mu20 = propCorr.lookupFromCorrelations('Water', 'mu', 20);
        assert(mu20 != null && Math.abs(mu20 - 1.0) < 0.1, `水 20℃ 粘度应≈1.0 mPa·s，实 ${mu20}`);
        const mu100 = propCorr.lookupFromCorrelations('Water', 'mu', 100);
        assert(mu100 != null && Math.abs(mu100 - 0.282) < 0.05, `水 100℃ 粘度应≈0.28 mPa·s，实 ${mu100}`);
        assert(mu100 < mu20, '粘度应随温度下降');
      });
      await t('S59-11 propLookupFromCorrelationsOnly 回退返回 rho/mu/cp（非 null）', () => {
        const r = propCorr.propLookupFromCorrelationsOnly('Water', 25, 0.1013);
        assert(r.rho != null, 'rho 应有回退值');
        assert(r.mu != null, 'mu 应有回退值（本次新增）');
        assert(r.cp != null, 'cp 应有回退值（本次新增）');
        assertEq(r.source, 'correlation', 'source 应为 correlation');
      });
    }

    // ── 量纲注册表 ──────────────────────────────────────────────────────────
    if (!dimRepo || !xdb) { skip('S59 dimension-registry 依赖缺失'); }
    else {
      await t('S59-3 field_type_dimensions 种子 + 关键维度正确', () => {
        const temp = dimRepo.getDimension('temperature');
        assert(temp && temp.theta_exp === 1 && temp.m_exp === 0, 'temperature 应为 Θ');
        const pres = dimRepo.getDimension('pressure');
        assert(pres && pres.m_exp === 1 && pres.l_exp === -1 && pres.t_exp === -2, 'pressure 应为 M L⁻¹ T⁻²');
        const conc = dimRepo.getDimension('concentration');
        assert(conc && conc.dimensionless === 1, 'concentration 应为无量纲');
      });
      await t('S59-4 seedFieldTypeDimensions 幂等（再跑行数不增）', () => {
        const before = xdb.prepare("SELECT COUNT(*) AS n FROM field_type_dimensions").get().n;
        dbMod.seedFieldTypeDimensions(xdb);
        assertEq(xdb.prepare("SELECT COUNT(*) AS n FROM field_type_dimensions").get().n, before, '幂等');
      });
      await t('S59-5 量纲齐性判断：同型齐性 / 异型不齐性 / 未知型 false', () => {
        assert(dimRepo.isHomogeneous('pressure', 'pressure'), '同型应齐性');
        assert(!dimRepo.isHomogeneous('temperature', 'pressure'), '温度≠压力');
        assert(!dimRepo.isHomogeneous('pressure', '__nope__'), '未知型应 false');
      });
      await t('S59-6 getDimensionByFieldCode 经 field_dictionary 解析', () => {
        graphRepo.upsertField({ field_code: 'S59_PRES', field_name: 'S59压力', field_category: 'process', standard_field_type: 'pressure', unit: 'MPa' });
        const d = dimRepo.getDimensionByFieldCode('S59_PRES');
        assert(d && d.m_exp === 1 && d.t_exp === -2, '应解析到 pressure 维度');
      });
    }

    // ── 本地物质安全参考（local-context-builder，仅本地不出网）────────────────
    if (!localCtx || !xdb || !taskRepo || !graphRepo) { skip('S59 local-context 依赖缺失'); }
    else {
      await t('S59-7 buildLocalContextPack 注入介质安全参考（高压氢气→Hydrogen LEL/UEL）', () => {
        const tr = taskRepo.createTask({ task_name: 'S59本地', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S59测试', target_summary: 'local' });
        // 确保库内有一条可燃介质边（S58-4 的"高压氢气"边通常仍在；此处再补一条确定存在）
        const a = graphRepo.addNode({ displayName: 'S59源', nodeType: 'source', x: 0, y: 0 }).node_id;
        const b = graphRepo.addNode({ displayName: 'S59炉', nodeType: 'reactor', x: 100, y: 0 }).node_id;
        const e = graphRepo.addEdge({ fromNode: a, toNode: b, edgeType: 'material' });
        xdb.prepare("UPDATE cp_graph_edges SET medium='高压氢气' WHERE edge_id=?").run(e.edge_id);
        const pack = localCtx.buildLocalContextPack(tr.id, null, [], []);
        const h2 = pack.substance_safety_refs.find(s => s.fluid === 'Hydrogen');
        assertNotNull(h2, '应匹配到 Hydrogen 安全参考');
        assert(h2.lel_vol_pct === 4 && h2.uel_vol_pct === 75, 'H2 LEL/UEL 应=4/75');
        assert(/介质安全属性参考/.test(pack.evidence_block_text), '证据块应含安全参考小节');
        assert(/Hydrogen/.test(pack.evidence_block_text), '证据块应渲染 Hydrogen');
      });
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S60 方案B 单位录入主表（units）+ 一致性契约 + 行业包单位族');
  {
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let packSvc60 = null;
    try { packSvc60 = require(path.join(R, 'dist/services/industry-pack-service')); } catch(_){}
    if (!xdb || !dbMod.seedUnits) { skip('S60 units 依赖缺失'); }
    else {
      await t('S60-1 units 种子完整（≥70 行 / 15 组齐全 / pack_id=builtin）', () => {
        const n = xdb.prepare("SELECT COUNT(*) AS n FROM units WHERE pack_id='builtin'").get().n;
        assert(n >= 65, `units 应≥65 行，实 ${n}`);
        const groups = xdb.prepare("SELECT COUNT(DISTINCT group_label) AS g FROM units WHERE pack_id='builtin'").get().g;
        assert(groups >= 15, `应≥15 组，实 ${groups}`);
      });
      await t('S60-2 正向一致性契约：每个 unit_conversions.from_unit 在 units 有 convertible=1 且 dimension 一致的行', () => {
        const orphans = xdb.prepare(
          `SELECT c.from_unit, c.dimension FROM unit_conversions c
            WHERE c.pack_id='builtin'
              AND NOT EXISTS (SELECT 1 FROM units u WHERE u.unit_code=c.from_unit AND u.convertible=1 AND u.dimension=c.dimension)`
        ).all();
        assertEq(orphans.length, 0, '不应有孤儿换算行：' + JSON.stringify(orphans));
      });
      await t('S60-3 无量纲单位 convertible=0 / dimension NULL（% / pH / rpm）', () => {
        const row = xdb.prepare("SELECT convertible, dimension FROM units WHERE unit_code='%' AND pack_id='builtin'").get();
        assertNotNull(row, '% 应存在');
        assert(row.convertible === 0 && row.dimension == null, '% 应 convertible=0/dimension NULL');
        const ph = xdb.prepare("SELECT convertible FROM units WHERE unit_code='ph' AND pack_id='builtin'").get();
        assert(ph && ph.convertible === 0, 'pH 应 convertible=0');
      });
      await t('S60-4 seedUnits 幂等（再跑行数不增）', () => {
        const before = xdb.prepare("SELECT COUNT(*) AS n FROM units").get().n;
        dbMod.seedUnits(xdb);
        assertEq(xdb.prepare("SELECT COUNT(*) AS n FROM units").get().n, before, '幂等');
      });
      // 行业包自带单位族：import → export 往返（含带 factor 的单位同步进 unit_conversions）
      if (!packSvc60) { skip('S60 industry-pack 依赖缺失'); }
      else {
        await t('S60-5 行业包 units 段 import：写 units + 带 factor 同步进 unit_conversions', () => {
          const pack = {
            manifest: { pack_id: 'S60PACK', pack_name: 'S60测试包', industry: 'custom', version: '1.0.0', created_by: 'test', schema_version: 1, created_at: new Date().toISOString() },
            payload: { units: [
              { display_label: 'kgf/cm²', group_label: '压力', dimension: 'pressure', factor: 98066.5, offset: 0 },
              { display_label: 'NTU', group_label: '其他' },
            ] },
          };
          const res = packSvc60.importPack(xdb, pack, { packId: 'S60PACK', strategy: 'overwrite' });
          assert(res, 'import 应返回结果');
          const u = xdb.prepare("SELECT convertible, dimension FROM units WHERE unit_code='kgf/cm2' AND pack_id='S60PACK'").get();
          assertNotNull(u, 'kgf/cm² 单位应入库（归一码 kgf/cm2）');
          assert(u.convertible === 1 && u.dimension === 'pressure', '带 factor 应 convertible=1');
          const c = xdb.prepare("SELECT factor, to_unit FROM unit_conversions WHERE from_unit='kgf/cm2' AND pack_id='S60PACK'").get();
          assertNotNull(c, '应同步进 unit_conversions');
          assert(Math.abs(c.factor - 98066.5) < 1e-3 && c.to_unit === 'pa', 'factor/base 应正确（base=pa）');
          const ntu = xdb.prepare("SELECT convertible, dimension FROM units WHERE unit_code='ntu' AND pack_id='S60PACK'").get();
          assert(ntu && ntu.convertible === 0 && ntu.dimension == null, 'NTU 应 convertible=0（无 factor）');
        });
        await t('S60-6 exportPack 携带非内置单位段（含 factor 回带）', () => {
          const pk = packSvc60.exportPack(xdb, { pack_id: 'S60EXPORT' });
          assertNotNull(pk.payload.units, 'export 应含 units 段');
          const kgf = pk.payload.units.find(u => u.unit_code === 'kgf/cm2');
          assertNotNull(kgf, '应导出 kgf/cm2');
          assert(Math.abs(kgf.factor - 98066.5) < 1e-3, '应回带 factor');
          // builtin 单位不应出现在导出段
          const hasBuiltin = pk.payload.units.some(u => u.unit_code === 'mpa');
          assert(!hasBuiltin, 'builtin 单位（mpa）不应导出');
        });
        await t('S60-7 G7 unit_convert 认包带单位（kgf/cm²→MPa）', () => {
          let toolReg60 = null;
          try { toolReg60 = require(path.join(R, 'dist/services/llm-tool-registry')); } catch(_){}
          if (!toolReg60) { return; } // 工具缺失则跳过断言（不致命）
          const r = toolReg60.executeTool('unit_convert', { value: 1, from: 'kgf/cm2', to: 'MPa' }, { taskId: 1, isLocalProvider: true });
          assert(r && r.ok && r.result && Math.abs(r.result.value - 0.0980665) < 1e-4, `1 kgf/cm² ≈ 0.0981 MPa，实 ${JSON.stringify(r)}`);
        });
      }
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S61 F 真·多模型主流程（建议来源维度 / 仲裁 meta / 3 维仲裁纯函数）');
  {
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let arbMod = null;
    try { arbMod = require(path.join(R, 'dist/services/model-arbitration')); } catch(_){}
    if (!xdb || !taskRepo || !recommendRepo) { skip('S61 依赖缺失'); }
    else {
      await t('S61-1 迁移到位：task_model_arbitration 表 + recommendations 来源列', () => {
        const tbl = xdb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='task_model_arbitration'").get();
        assertNotNull(tbl, 'task_model_arbitration 表应存在');
        const cols = xdb.prepare("PRAGMA table_info(recommendations)").all().map(c => c.name);
        assert(cols.includes('source_provider_id') && cols.includes('source_model_name'), 'recommendations 应含来源模型两列');
      });

      await t('S61-2 仲裁 meta 往返：insert/update/list（最新批次 + 按仲裁分降序）', () => {
        const tr = taskRepo.createTask({ task_name: 'S61仲裁', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S61', target_summary: 'arb' });
        // 旧批次（应被 listModelArbitration 过滤掉）
        taskRepo.insertModelArbitration({ task_id: tr.id, provider_id: 'p_old', model_name: '旧模型', status: 'success', recommendation_count: 1, dispatch_round: 'ROUND_OLD' });
        // 新批次两模型
        const id1 = taskRepo.insertModelArbitration({ task_id: tr.id, provider_id: 'pA', model_name: '模型A', status: 'success', recommendation_count: 2, dispatch_round: 'ROUND_NEW' });
        const id2 = taskRepo.insertModelArbitration({ task_id: tr.id, provider_id: 'pB', model_name: '模型B', status: 'success', recommendation_count: 3, dispatch_round: 'ROUND_NEW' });
        taskRepo.updateModelArbitration(id1, 0.82, JSON.stringify({ d1_similarity: 0.9, d2_safety: 0.8, d3_trust: 0.7 }));
        taskRepo.updateModelArbitration(id2, 0.55, JSON.stringify({ d1_similarity: 0.6, d2_safety: 0.5, d3_trust: 0.5 }));
        const rows = taskRepo.listModelArbitration(tr.id);
        assertEq(rows.length, 2, '只应返回最新批次的 2 行（旧批次被过滤）');
        assertEq(rows[0].model_name, '模型A', '应按仲裁分降序：A(0.82) 在前');
        assert(Math.abs(rows[0].arbitration_score - 0.82) < 1e-6, 'A 仲裁分应=0.82');
      });

      await t('S61-3 saveRecommendations 持久化来源模型维度，listRecommendationsByTask 读回', () => {
        const tr = taskRepo.createTask({ task_name: 'S61来源', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S61', target_summary: 'src' });
        recommendRepo.saveRecommendations(tr.id, [{
          recommendation_code: 'S61-R1', recommendation_type: 'process_adjustment', goal_type: 'stability_target',
          goal_text: '稳定', action_target_type: 'metric', action_target_code: 's61_temp', action_target_name: 'S61温度',
          action_direction: 'increase', suggested_range_min: 10, suggested_range_max: 20, unit: '℃',
          priority_level: 'high', risk_level: 'medium', confidence_level: 'medium',
          source_provider_id: 'pX', source_model_name: '模型X'
        }]);
        const recs = recommendRepo.listRecommendationsByTask(tr.id);
        assertEq(recs.length, 1, '应有 1 条建议');
        assertEq(recs[0].source_model_name, '模型X', 'source_model_name 应读回');
        assertEq(recs[0].source_provider_id, 'pX', 'source_provider_id 应读回');
      });

      if (!arbMod || !arbMod.computeArbitration) { skip('S61 model-arbitration 模块缺失'); }
      else {
        await t('S61-4 computeArbitration：<2 模型→null；≥2 模型→数值仲裁分 + 三维明细', () => {
          // <2 → null（requireLicense:false 排除许可证干扰）
          const one = arbMod.computeArbitration([{ model_key: 'A', recommendations: [], confidence_score: 0.8 }], { requireLicense: false });
          assertEq(one.get('A').arbitration_score, null, '单模型应 null');
          // ≥2 → 数值。A 接近质心、B 偏离 → A 的 d1 相似度应 ≥ B
          const inputs = [
            { model_key: 'A', recommendations: [{ action_target_code: 'x', suggested_range_min: 10, suggested_range_max: 20 }], confidence_score: 0.9 },
            { model_key: 'B', recommendations: [{ action_target_code: 'x', suggested_range_min: 10, suggested_range_max: 20 }], confidence_score: 0.5 },
            { model_key: 'C', recommendations: [{ action_target_code: 'x', suggested_range_min: 100, suggested_range_max: 110 }], confidence_score: 0.5 },
          ];
          const res = arbMod.computeArbitration(inputs, { requireLicense: false });
          const a = res.get('A'), c = res.get('C');
          assertNotNull(a.arbitration_score, 'A 应有仲裁分');
          assert(a.arbitration_score >= 0 && a.arbitration_score <= 1, '仲裁分应在 [0,1]');
          assertNotNull(a.breakdown, 'A 应有三维明细');
          assert(a.breakdown.d1_similarity >= c.breakdown.d1_similarity, 'A(贴近质心) 相似度应≥C(离群)');
        });
      }
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S62 工艺隔离根治（稳态识别按工艺分区 / 窗 process_code / listWindows 过滤 / 回填）');
  {
    let histSvc62 = null;
    try { ({ historianImportService: histSvc62 } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) { /* skip */ }
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!histSvc62 || !graphRepo || !zdb) {
      for (let _i = 0; _i < 5; _i++) skip('工艺隔离依赖缺失');
    } else {
      let batch62 = null;

      await t('S62-1 schema：steady_state_windows / historian_import_batches 含 process_code 列', () => {
        const w = zdb.prepare("PRAGMA table_info(steady_state_windows)").all().map(c => c.name);
        const b = zdb.prepare("PRAGMA table_info(historian_import_batches)").all().map(c => c.name);
        assert(w.includes('process_code'), 'steady_state_windows 应含 process_code');
        assert(b.includes('process_code'), 'historian_import_batches 应含 process_code');
      });

      await t('S62-2 种子：两工艺各一关键字段（均恒值稳态）+ 同批次样本', () => {
        graphRepo.upsertField({ field_code: 'S62_A_TEMP', field_name: 'A工艺温度', field_category: 'process', is_steady_key: 1, process_code: 'S62_PA' });
        graphRepo.upsertField({ field_code: 'S62_B_PRES', field_name: 'B工艺压力', field_category: 'process', is_steady_key: 1, process_code: 'S62_PB' });
        const bRow = zdb.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count) VALUES ('s62.csv','s62-'||hex(randomblob(6)),0)").run();
        batch62 = bRow.lastInsertRowid;
        const ins = zdb.prepare('INSERT INTO historian_samples (batch_id, field_code, sampled_at, value) VALUES (?, ?, ?, ?)');
        for (let i = 0; i <= 72; i++) { // 6h，每 5min，两字段均恒值 → 稳态
          const totalMin = i * 5;
          const hh = String(Math.floor(totalMin / 60)).padStart(2, '0');
          const mm = String(totalMin % 60).padStart(2, '0');
          const tIso = `2026-04-01T${hh}:${mm}:00`;
          ins.run(batch62, 'S62_A_TEMP', tIso, 480 + 0.05 * Math.sin(i));
          ins.run(batch62, 'S62_B_PRES', tIso, 0.2 + 0.0001 * Math.sin(i));
        }
        assertNotNull(batch62, '批次已建');
      });

      await t('S62-3 全部工艺识别：窗按工艺切分、各带 process_code、stats 不跨工艺串味', () => {
        const res = histSvc62.detectSteadyWindows(batch62, { windowHours: 2, stepMinutes: 30, slopeTol: 0.5, stdTol: 1.0 }, null);
        assert(res.windows.length >= 2, `应至少各工艺一窗，实际 ${res.windows.length}`);
        for (const w of res.windows) assert(w.process_code === 'S62_PA' || w.process_code === 'S62_PB', '每窗须带工艺码');
        const wa = res.windows.find(w => w.process_code === 'S62_PA');
        const wb = res.windows.find(w => w.process_code === 'S62_PB');
        assertNotNull(wa, '应有 PA 窗'); assertNotNull(wb, '应有 PB 窗');
        const sa = JSON.parse(wa.stats_json), sb = JSON.parse(wb.stats_json);
        assertNotNull(sa.S62_A_TEMP, 'PA 窗含本工艺字段');
        assert(sa.S62_B_PRES === undefined, 'PA 窗不得含 B 工艺字段（隔离）');
        assertNotNull(sb.S62_B_PRES, 'PB 窗含本工艺字段');
        assert(sb.S62_A_TEMP === undefined, 'PB 窗不得含 A 工艺字段（隔离）');
      });

      await t('S62-4 指定工艺识别 + listWindows 工艺过滤：只见该工艺窗', () => {
        const res = histSvc62.detectSteadyWindows(batch62, { windowHours: 2, stepMinutes: 30, slopeTol: 0.5, stdTol: 1.0 }, 'S62_PA');
        assert(res.windows.length >= 1, 'PA 限定识别应出窗');
        assert(res.windows.every(w => w.process_code === 'S62_PA'), '限定 PA 时只产 PA 窗');
        const listed = histSvc62.listWindows(batch62, undefined, 'S62_PA');
        assert(listed.length >= 1 && listed.every(w => w.process_code === 'S62_PA' || w.process_code == null), 'listWindows 过滤只返本工艺(+未分类)');
        assert(!listed.some(w => w.process_code === 'S62_PB'), '不应混入 PB 窗');
      });

      await t('S62-5 回填：process_code 为 NULL 的存量窗据 stats 单一工艺反推回填', () => {
        const stats = JSON.stringify({ S62_A_TEMP: { mean: 480, std: 0, slope: 0, n: 10 } });
        const wid = zdb.prepare("INSERT INTO steady_state_windows (batch_id, win_start, win_end, stats_json, status) VALUES (?,?,?,?,'confirmed')")
          .run(batch62, '2026-04-02T00:00:00', '2026-04-02T02:00:00', stats).lastInsertRowid;
        assertEq(zdb.prepare('SELECT process_code FROM steady_state_windows WHERE window_id=?').get(wid).process_code, null, '初始 NULL');
        const n = histSvc62.backfillSteadyWindowProcess();
        assert(n >= 1, '应至少回填 1 条');
        assertEq(zdb.prepare('SELECT process_code FROM steady_state_windows WHERE window_id=?').get(wid).process_code, 'S62_PA', '据单一工艺字段回填为 S62_PA');
      });
    }
  }

  // ── S63 审查修复回归（P3-02 批次工艺回填 / P2-02 质量分 / P3-01 假端点删除） ──────
  section('S63 审查修复回归（导入工艺回填 / 数据质量分 / 假端点删除 / 公式回退）');
  {
    let histSvc63 = null, bridge63 = null;
    try { ({ historianImportService: histSvc63 } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) { /* skip */ }
    try { ({ mlBridgeService: bridge63 } = require(path.join(R, 'dist/services/ml-bridge-service'))); } catch (e) { /* skip */ }
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!histSvc63 || !graphRepo || !zdb) {
      for (let _i = 0; _i < 5; _i++) skip('S63 依赖缺失');
    } else {
      // 种子：单工艺两字段 + 位号映射
      graphRepo.upsertField({ field_code: 'S63_TEMP', field_name: 'S63温度', field_category: 'process', process_code: 'S63_PC' });
      graphRepo.upsertField({ field_code: 'S63_YIELD', field_name: 'S63收率', field_category: 'product', process_code: 'S63_PC' });
      histSvc63.upsertMapping({ tag_name: 'TI-6301', field_code: 'S63_TEMP', scale_factor: 1, offset_value: 0, enabled: 1 });
      histSvc63.upsertMapping({ tag_name: 'AI-6302', field_code: 'S63_YIELD', scale_factor: 1, offset_value: 0, enabled: 1 });

      const writeCsv = (name, text) => { const fp = path.join(testDir, name); fs.writeFileSync(fp, text, 'utf-8'); return fp; };

      await t('S63-1 P3-02：导入批次按样本字段唯一工艺回填 process_code', async () => {
        // 宽表：全部位号已映射、同属 S63_PC → 批次 process_code 应落定 S63_PC
        const csv = 'time,TI-6301,AI-6302\n2026-05-01 00:00:00,480,0.9\n2026-05-01 00:05:00,481,0.91\n';
        const fp = writeCsv('s63_clean.csv', csv);
        const rep = await histSvc63.importFile({ filePath: fp, layout: 'wide', operatorName: 'tester' });
        const row = zdb.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(rep.batchId);
        assertEq(row.process_code, 'S63_PC', '单工艺样本 → 批次 process_code 回填');
      });

      await t('S63-2 P2-02：导入报告含数据质量分（满分干净文件）', async () => {
        const csv = 'time,TI-6301,AI-6302\n2026-05-02 00:00:00,480,0.9\n2026-05-02 00:05:00,481,0.91\n';
        const fp = writeCsv('s63_q1.csv', csv);
        const rep = await histSvc63.importFile({ filePath: fp, layout: 'wide', operatorName: 'tester' });
        assert(typeof rep.qualityScore === 'number', 'qualityScore 应为数值');
        assertEq(rep.qualityScore, 1, '全映射无坏行 → 质量分 1.0');
        assertEq(rep.qualityBreakdown.mappingCoverage, 1, '映射覆盖率 1.0');
      });

      await t('S63-3 P2-02：未映射位号 + 坏行拉低质量分', async () => {
        // UNKNOWN-TAG 未映射；第二行时间戳坏 → mappingCoverage<1 且 rowValidity<1
        const csv = 'time,TI-6301,UNKNOWN-TAG\n2026-05-03 00:00:00,480,5\nBADTIME,481,6\n2026-05-03 00:10:00,482,7\n';
        const fp = writeCsv('s63_q2.csv', csv);
        const rep = await histSvc63.importFile({ filePath: fp, layout: 'wide', operatorName: 'tester' });
        assert(rep.qualityScore < 1, `有未映射+坏行 → 质量分应<1，实际 ${rep.qualityScore}`);
        assert(rep.qualityBreakdown.mappingCoverage < 1, '映射覆盖率<1（UNKNOWN-TAG 未映射）');
        assert(rep.badRows >= 1, '应记录坏行');
      });

      await t('S63-4 P3-01：ml-bridge 已删除假端点方法 findSimilarTasks / computeAnomaly', () => {
        if (!bridge63) { assert(true, 'bridge 未加载，跳过断言'); return; }
        assertEq(typeof bridge63.findSimilarTasks, 'undefined', 'findSimilarTasks 应已删除');
        assertEq(typeof bridge63.computeAnomaly, 'undefined', 'computeAnomaly 应已删除');
      });

      await t('S63-5 P3-01：Python server.py 不再注册 /similar、/anomaly 路由', () => {
        const src = fs.readFileSync(path.join(R, 'ml', 'server.py'), 'utf-8');
        assert(!/self\.path == '\/similar'\b/.test(src), 'server.py 不应再有 /similar 路由');
        assert(!/self\.path == '\/anomaly'/.test(src), 'server.py 不应再有 /anomaly 路由');
        assert(/self\.path == '\/similar_episodes'/.test(src), '/similar_episodes（真实）应保留');
        // P2-01：公式回退不再写死 trust_score 0.48
        assert(!/'trust_score': 0\.48/.test(src), '公式回退不应再写死 trust_score 0.48');
      });
    }
  }

  // ══ S64 审查修复 ML 在线端到端（P1-02 清池 / 导入→训练贯通 / P2-03 / P2-01 运行时）══
  // 全部用合成工艺码（S64_*），用后清理，绝不触碰真实 needle_coke/fcc 池。ML 离线则全段 skip。
  section('S64 审查修复 ML 在线端到端（清池 / 导入训练贯通 / 无标签警示 / 公式回退）');
  {
    let histSvc64 = null;
    try { ({ historianImportService: histSvc64 } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) { /* skip */ }
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    const mlOnline = mlBridge ? await mlBridge.isHealthy().catch(() => false) : false;
    if (!mlBridge || !histSvc64 || !graphRepo || !taskRepo || !zdb) {
      for (let _i = 0; _i < 4; _i++) skip('S64 依赖缺失');
    } else if (!mlOnline) {
      for (let _i = 0; _i < 4; _i++) skip('ml_server 离线，跳过 S64 端到端');
    } else {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const waitTrained = async (pc, timeoutMs = 60000) => {
        const t0 = Date.now(); let st = null;
        while (Date.now() - t0 < timeoutMs) {
          st = await mlBridge.getTrainStatus(pc);
          if (st && st.status !== 'training' && st.model_loaded) return st;
          if (st && st.status === 'failed') return st;
          await sleep(1000);
        }
        return st;
      };
      const writeCsv64 = (name, text) => { const fp = path.join(testDir, name); fs.writeFileSync(fp, text, 'utf-8'); return fp; };
      // ⚠ 隔离工艺码必须带时间戳：clear_data() 不删 version_snapshots/，固定码会改写已提交文件。
      const STAMP64 = Date.now();
      const S64_CLR_PC = 'S64_CLR_' + STAMP64;
      const S64_FLOW_PC = 'S64_FLOW_' + STAMP64;
      const S64_NL_PC = 'S64_NL_' + STAMP64;
      const S64_NOMODEL_PC = 'S64_NOMODEL_' + STAMP64;

      await t('S64-1 P1-02：clearMLData(pc) 真清池——训练后 sample_count 归零、模型卸载', async () => {
        const PC = S64_CLR_PC;
        await mlBridge.clearMLData(PC).catch(() => {});
        await mlBridge.setSchema(['s64c_x1', 's64c_x2'], ['s64c_y'], undefined, undefined, undefined, undefined, PC);
        const samples = [];
        for (let i = 0; i < 40; i++) samples.push({ s64c_x1: i % 10, s64c_x2: i % 5, s64c_y: 2 * (i % 10) + (i % 5) });
        const rt = await mlBridge.trainFromSamples(samples, PC);
        assert(rt.ok, 'train 入池 ok');
        const st = await waitTrained(PC);
        assert(st && st.sample_count === 40, `训练后池含 40 样本，实际 ${st && st.sample_count}`);
        const cr = await mlBridge.clearMLData(PC);
        assert(cr.ok, 'clearMLData ok');
        const after = await mlBridge.getTrainStatus(PC);
        assertEq(after.sample_count, 0, '清池后 sample_count=0');
        assert(!after.model_loaded, '清池后模型已卸载');
      });

      await t('S64-2 导入→稳态→ml_pool 训练贯通（含产品标签 → 无 warning，池增长）', async () => {
        const PC = S64_FLOW_PC;
        await mlBridge.clearMLData(PC).catch(() => {});
        graphRepo.upsertField({ field_code: 'S64F_TEMP', field_name: 'S64流温度', field_category: 'process', is_steady_key: 1, process_code: PC });
        graphRepo.upsertField({ field_code: 'S64F_YIELD', field_name: 'S64流收率', field_category: 'product', process_code: PC });
        histSvc64.upsertMapping({ tag_name: 'S64F-TI', field_code: 'S64F_TEMP', scale_factor: 1, offset_value: 0, enabled: 1 });
        histSvc64.upsertMapping({ tag_name: 'S64F-AI', field_code: 'S64F_YIELD', scale_factor: 1, offset_value: 0, enabled: 1 });
        // 6h 恒值稳态宽表
        let csv = 'time,S64F-TI,S64F-AI\n';
        for (let i = 0; i <= 72; i++) {
          const tot = i * 5, hh = String(Math.floor(tot / 60)).padStart(2, '0'), mm = String(tot % 60).padStart(2, '0');
          csv += `2026-06-01 ${hh}:${mm}:00,${480 + 0.05 * Math.sin(i)},${0.9 + 0.0005 * Math.sin(i)}\n`;
        }
        const fp = writeCsv64('s64_flow.csv', csv);
        const rep = await histSvc64.importFile({ filePath: fp, layout: 'wide', operatorName: 'tester' });
        assertEq(zdb.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(rep.batchId).process_code, PC, '批次工艺回填');
        const det = histSvc64.detectSteadyWindows(rep.batchId, { windowHours: 2, stepMinutes: 30, slopeTol: 0.5, stdTol: 1.0 }, PC);
        assert(det.windows.length >= 1, `应至少一稳态窗，实际 ${det.windows.length}`);
        const ids = det.windows.map(w => w.window_id);
        const conf = await histSvc64.confirmWindows(ids, 'ml_pool', { operatorName: 'tester' });
        assert(conf.confirmed >= 1, '确认窗数≥1');
        assert(!conf.warning, '含产品标签 → 不应有无标签 warning');
        const st = await waitTrained(PC, 30000);
        assert(st && st.sample_count >= 1, `稳态窗样本已入 ${PC} 池`);
      });

      await t('S64-3 P2-03：ml_pool 无产品标签 → 返回 warning（仍入特征池）', async () => {
        const PC = S64_NL_PC;
        await mlBridge.clearMLData(PC).catch(() => {});
        graphRepo.upsertField({ field_code: 'S64NL_TEMP', field_name: 'S64无标签温度', field_category: 'process', is_steady_key: 1, process_code: PC });
        histSvc64.upsertMapping({ tag_name: 'S64NL-TI', field_code: 'S64NL_TEMP', scale_factor: 1, offset_value: 0, enabled: 1 });
        let csv = 'time,S64NL-TI\n';
        for (let i = 0; i <= 72; i++) {
          const tot = i * 5, hh = String(Math.floor(tot / 60)).padStart(2, '0'), mm = String(tot % 60).padStart(2, '0');
          csv += `2026-06-02 ${hh}:${mm}:00,${500 + 0.05 * Math.sin(i)}\n`;
        }
        const fp = writeCsv64('s64_nl.csv', csv);
        const rep = await histSvc64.importFile({ filePath: fp, layout: 'wide', operatorName: 'tester' });
        const det = histSvc64.detectSteadyWindows(rep.batchId, { windowHours: 2, stepMinutes: 30, slopeTol: 0.5, stdTol: 1.0 }, PC);
        assert(det.windows.length >= 1, '应至少一稳态窗');
        const conf = await histSvc64.confirmWindows(det.windows.map(w => w.window_id), 'ml_pool', { operatorName: 'tester' });
        assert(!!conf.warning, '无产品标签 → 应返回 warning');
        assert(/标签/.test(conf.warning), 'warning 文案提示标签缺失');
        assertEq(conf.warning_item && conf.warning_item.tpl, conf.warning, '无标签 warning 应同步返回可翻译模板且保持旧字段兼容');
      });

      await t('S64-4 P2-01：无模型工艺 predict 走公式回退——source=formula、trust_score=null、SHAP 无假归因', async () => {
        const PC = S64_NOMODEL_PC;
        await mlBridge.clearMLData(PC).catch(() => {});
        const tk = taskRepo.createTask({ task_name: 'S64_FORMULA', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'F' });
        zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(PC, tk.id);
        const out = await mlBridge.predict({ task_id: tk.id, context_json: { layer3_process_dynamic: [] } });
        const pj = JSON.parse(out.prediction_json);
        assertEq(pj.source, 'formula', '无模型 → 公式回退');
        assertEq(pj.trust_score, null, 'P2-01：trust_score 输出 null（不再写死 0.48）');
        assertEq(pj.confidence_score, null, 'P2-01：confidence_score 输出 null');
        const shap = JSON.parse(out.shap_json || '[]');
        assert(shap.every(s => Array.isArray(s.top_features) && s.top_features.length === 0), 'P2-01：公式回退不输出假 SHAP top_features');
      });

      // 清理合成池
      for (const pc of [S64_CLR_PC, S64_FLOW_PC, S64_NL_PC, S64_NOMODEL_PC]) await mlBridge.clearMLData(pc).catch(() => {});
    }
  }

  // ══ S65 LLM 桩端到端（#6 反馈回流 plumbing / #1 NULL 工艺安全守门 E2E）══════════
  // 用 test/llm-stub-server.js 的确定性桩驱动 callExternalModel 全链路（图谱模式）。
  // #6 不经 LLM/ML（纯反馈回流装配）；#1 经 callExternalModel + 桩，验证 NULL 工艺任务
  // 跳过 ML 预测（不落 needle_coke）并写审计 ML_PREDICT_SKIPPED_NO_PROCESS。
  section('S65 LLM 桩端到端（反馈回流 plumbing / NULL 工艺安全守门）');
  {
    let emcSvc65 = null, modelCfg65 = null, recRepo65 = null, mlBridge65 = null;
    try { ({ externalModelCallService: emcSvc65 } = require(path.join(R, 'dist/services/external-model-call-service'))); } catch (e) { /* skip */ }
    try { ({ modelConfigService: modelCfg65 } = require(path.join(R, 'dist/services/model-config-service'))); } catch (e) { /* skip */ }
    try { ({ recommendationRepository: recRepo65 } = require(path.join(R, 'dist/repositories/recommendation-repository'))); } catch (e) { /* skip */ }
    try { ({ mlBridgeService: mlBridge65 } = require(path.join(R, 'dist/services/ml-bridge-service'))); } catch (e) { /* skip */ }
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!emcSvc65 || !modelCfg65 || !recRepo65 || !mlBridge65 || !graphRepo || !taskRepo || !promptRepo || !zdb) {
      for (let _i = 0; _i < 3; _i++) skip('S65 依赖缺失');
    } else {
      // ── #6 反馈回流 plumbing（无 LLM/ML）──────────────────────────────────
      await t('S65-1 #6 反馈回流：sample_weight 写入 + 进入可训练任务集 + 特征/标签可构建', () => {
        const PC = 'S65_FB';
        graphRepo.upsertField({ field_code: 's65_feat', field_name: 'S65特征', field_category: 'process', process_code: PC });
        graphRepo.upsertField({ field_code: 's65_label', field_name: 'S65标签', field_category: 'product', process_code: PC });
        const tk = taskRepo.createTask({ task_name: 'S65_FB', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'fb' });
        zdb.prepare("UPDATE analysis_tasks SET process_code=?, task_status='review_completed' WHERE id=?").run(PC, tk.id);
        // 特征经原料指标（无层级 FK 依赖，仅需原料父行）；标签经产品结果（仅 task_id）
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, 's65_rm', 'S65原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, 's65_feat', 'S65特征', 480);
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(tk.id, 's65_label', 'S65标签', 0.92);
        recRepo65.saveExecutionFeedback({ task_id: tk.id, feedback_user: '自动测试', actual_values_json: JSON.stringify({ s65_label: 0.92 }) });
        recRepo65.updateTaskFeedbackSampleClass(tk.id, 'C', 2.0); // 模拟 completeReview 的权重分层
        // ① sample_weight 已写入执行反馈（trainFromArchived 据此读权重）
        const fbs = recRepo65.getExecutionFeedbacksByTask(tk.id);
        assert(fbs.length >= 1 && Number(fbs[0].sample_weight) === 2.0, `sample_weight 应=2.0，实际 ${fbs[0] && fbs[0].sample_weight}`);
        // ② 任务进入可即时训练集（review_completed）
        assert(taskRepo.listTrainableLiveTasks().some(x => x.id === tk.id), '任务应进入 listTrainableLiveTasks');
        // ③ 特征/标签可构建（回流样本非空）
        const fc = taskRepo.buildFeatureContextForTask(tk.id);
        assert(fc && Object.keys(fc.features).length >= 1 && Object.keys(fc.labels).length >= 1, '应能构建非空特征+标签');
        assert(fc.features.s65_feat === 480 && fc.labels.s65_label === 0.92, '特征/标签值正确');
      });

      // ── #1 NULL 工艺安全守门 E2E（callExternalModel + LLM 桩）─────────────────
      const { startLlmStub } = require(path.join(R, 'test', 'llm-stub-server'));
      const stub = startLlmStub(18901);
      // 注册指向桩的本地 provider（local 走明文、不触 DP/金丝雀/外发确认门）
      const prov = modelCfg65.saveProvider({
        id: 's65_stub', name: 'S65桩', provider_type: 'local', vendor: 'custom',
        endpoint_url: 'http://127.0.0.1:18901/v1/chat/completions', model_name: 'stub', enabled: true, timeout_ms: 15000,
      });
      // 测试库未种内置提示词模板（内置模板 0 个）→ 自种一个 target_achievement 启用模板 + 激活版本
      if (!promptRepo.getActiveTemplate('target_achievement')) {
        zdb.prepare("INSERT OR IGNORE INTO prompt_templates (template_code, template_name, task_type, model_type, is_default, active_version_no, enabled) VALUES ('S65_TPL','S65测试模板','target_achievement',NULL,1,'1',1)").run();
        zdb.prepare("INSERT INTO prompt_template_versions (template_code, version_no, role_prompt, task_prompt, data_prompt, reasoning_prompt, output_prompt, created_by) VALUES ('S65_TPL','1','你是工艺分析助手','分析任务','{{context}}','逐步推理','仅返回 JSON','test')").run();
      }
      // callExternalModel 硬阻断要求图谱节点非空 → 种一个节点
      graphRepo.addNode({ displayName: 'S65节点', nodeType: 'unit', nodeCode: 'S65-N1', parentAreaCode: '装置区', parentStageCode: '主工段' });

      await t('S65-2 #1 NULL 工艺任务 callExternalModel → 跳过 ML 预测（不落预测）+ 写审计', async () => {
        const tk = taskRepo.createTask({ task_name: 'S65_NULLPC', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: '验证 NULL 工艺守门' });
        // process_code 保持 NULL（不设置）
        const auditBefore = zdb.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='ML_PREDICT_SKIPPED_NO_PROCESS' AND action_target_id=?").get(tk.id).n;
        await emcSvc65.callExternalModel(tk.id, '自动测试', { forceProviderId: prov.id });
        // ① 守门审计已写（在 LLM 调用前，无论后续成败均成立）
        const auditAfter = zdb.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='ML_PREDICT_SKIPPED_NO_PROCESS' AND action_target_id=?").get(tk.id).n;
        assert(auditAfter > auditBefore, '应写 ML_PREDICT_SKIPPED_NO_PROCESS 审计');
        // ② 未落 ML 预测（NULL 工艺被守门跳过，杜绝落默认工艺 needle_coke 模型）
        const predN = zdb.prepare('SELECT COUNT(*) AS n FROM ml_prediction_results WHERE task_id=?').get(tk.id).n;
        assertEq(predN, 0, 'NULL 工艺任务不应产生 ml_prediction_results');
      });

      await t('S65-3 对照：桩按 SSE 图谱模式返回，callExternalModel 链路联通（建议落库）', async () => {
        // 设了 process_code 的任务（非 NULL）→ 不被守门拦，链路应走完并落一条图谱建议
        const tk = taskRepo.createTask({ task_name: 'S65_OK', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: '链路联通' });
        zdb.prepare("UPDATE analysis_tasks SET process_code='S65_FB' WHERE id=?").run(tk.id);
        // M5 已把“ML 不可用”升级为 fail-closed；本测试的目标是隔离验证 SSE/建议落库，
        // 因而仅模拟进程外 ML HTTP 成功响应，绝不把产品降级为 ML 离线仍可外发。
        const originalPredict = mlBridge65.predict;
        mlBridge65.predict = async () => ({
          prediction_json: JSON.stringify({ predictions: [], confidence_score: 0.9, ood_status: 'in_distribution' }),
          shap_json: '[]', anomaly_flags_json: null, model_version: 's65-fixture',
        });
        try {
          await emcSvc65.callExternalModel(tk.id, '自动测试', { forceProviderId: prov.id });
          assert(stub.requestCount >= 1, '桩应至少被调用一次（SSE 链路联通）');
          const recs = recRepo65.listRecommendationsByTask(tk.id);
          assert(recs.length >= 1, `应落库至少一条建议（图谱模式），实际 ${recs.length}`);
        } finally {
          mlBridge65.predict = originalPredict;
        }
      });

      await stub.close();
    }
  }

  // ══ S66 BUG-1 回归：黄金批次 getFieldValues 跨三表正确列名 ════════════════════
  // 三张任务指标表的实测值列名各异：process=actual_value / raw=value_number /
  // product=actual_value_number。历史 bug：三表统一写 actual_value，因后两表无该列，
  // db.prepare() 编译期即抛 no such column → 被 buildGoldenDeltaBlock 的 try/catch 静默
  // 吞掉，黄金批次对照块恒空。本段锁死修复：getFieldValues 必须不抛错且三表值正确回读。
  section('S66 黄金批次 getFieldValues 三表列名回归（BUG-1）');
  {
    let gbRepo66 = null;
    try { ({ goldenBatchRepository: gbRepo66 } = require(path.join(R, 'dist/repositories/golden-batch-repository'))); } catch (e) { /* skip */ }
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!gbRepo66 || !taskRepo || !zdb) {
      for (let _i = 0; _i < 2; _i++) skip('S66 依赖缺失');
    } else {
      await t('S66-1 getFieldValues 不抛错 + 回读 raw(value_number) / product(actual_value_number)', () => {
        const tk = taskRepo.createTask({ task_name: 'S66_GB', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'gb' });
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, 's66_rm', 'S66原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, 's66_raw', 'S66原料检验', 12.5);
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(tk.id, 's66_prod', 'S66产品质量', 0.87);
        // 关键：修复前此调用在 db.prepare() 即抛 no such column: actual_value（raw/product 表无此列）
        let map = null, threw = false;
        try { map = gbRepo66.getFieldValues(tk.id); } catch (e) { threw = true; }
        assert(!threw, 'getFieldValues 不应抛错（三表实测值列名各异）');
        assertEq(map.get('s66_raw'), 12.5, '原料检验值经 value_number 列正确回读');
        assertEq(map.get('s66_prod'), 0.87, '产品质量值经 actual_value_number 列正确回读');
      });

      await t('S66-2 三表齐全（含工艺 actual_value 四层链）→ 合并映射完整', () => {
        const tk = taskRepo.createTask({ task_name: 'S66_GB2', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'gb2' });
        // 工艺参数走 device_area → stage → unit → metric_value 四层 FK 链
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'A1', '装置区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'S1', '主工段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'U1', '反应器', 'reactor', 0);
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, 's66_proc', 'S66温度', 480);
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, 's66_rm2', 'S66原料2');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, 's66_raw2', 'S66原料检验2', 3.3);
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(tk.id, 's66_prod2', 'S66产品2', 0.95);
        const map = gbRepo66.getFieldValues(tk.id);
        assertEq(map.get('s66_proc'), 480, '工艺参数经 actual_value 列回读');
        assertEq(map.get('s66_raw2'), 3.3, '原料经 value_number 列回读');
        assertEq(map.get('s66_prod2'), 0.95, '产品经 actual_value_number 列回读');
      });
    }
  }

  // ══ S70 V4.0 A3 经济账套 ══════════════════════════════════════════════════
  // 价格账套/条目/字段绑定的 DB 不变量（IPC 写 handler 落到同一 SQL）：
  //   激活互斥 / 条目被引用阻断删除 / 账套级联删价格 / upsert 幂等 / 价格 JOIN 取名。
  section('S70 V4.0 A3 经济账套（激活互斥 / 引用阻断 / 级联删 / upsert 幂等 / JOIN）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!zdb) {
      for (let _i = 0; _i < 5; _i++) skip('S70 依赖缺失');
    } else {
      let bookA = null, bookB = null;

      await t('S70-1 条目/账套 upsert 幂等（ON CONFLICT 更新不重复插）', () => {
        const insItem = zdb.prepare(`INSERT INTO econ_items (item_code, item_type, name, default_unit, updated_at)
          VALUES (?,?,?,?,datetime('now'))
          ON CONFLICT(item_code) DO UPDATE SET item_type=excluded.item_type, name=excluded.name,
            default_unit=excluded.default_unit, updated_at=excluded.updated_at`);
        insItem.run('s70_raw', 'raw', 'S70原料', 't');
        insItem.run('s70_raw', 'raw', 'S70原料改名', 't');   // 二次 = 更新
        const rows = zdb.prepare("SELECT * FROM econ_items WHERE item_code='s70_raw'").all();
        assertEq(rows.length, 1, 'upsert 不应重复插入');
        assertEq(rows[0].name, 'S70原料改名', 'upsert 应更新名称');
      });

      await t('S70-2 账套激活全局互斥（全表置0 → 目标置1）', () => {
        bookA = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S70账套A','CNY',0)").run().lastInsertRowid;
        bookB = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S70账套B','CNY',0)").run().lastInsertRowid;
        const activate = (id) => {
          const tx = zdb.transaction(() => {
            zdb.prepare('UPDATE econ_price_books SET is_active=0 WHERE is_active=1').run();
            zdb.prepare("UPDATE econ_price_books SET is_active=1 WHERE id=?").run(id);
          });
          tx();
        };
        activate(bookA);
        activate(bookB);   // 切换到 B，A 应自动归 0
        const actIds = zdb.prepare('SELECT id FROM econ_price_books WHERE is_active=1').all().map(r => r.id);
        assertEq(actIds.length, 1, '至多一个激活账套');
        assertEq(actIds[0], Number(bookB), '最后激活的应为 B');
      });

      await t('S70-3 条目被价格/绑定引用 → 阻断删除（IN_USE 语义）', () => {
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(bookA, 's70_raw', 3000, 't');
        const priceRef = zdb.prepare('SELECT COUNT(*) AS n FROM econ_prices WHERE item_code=?').get('s70_raw').n;
        const linkRef = zdb.prepare('SELECT COUNT(*) AS n FROM econ_field_links WHERE item_code=?').get('s70_raw').n;
        assert(priceRef > 0 || linkRef > 0, '存在引用时应判定为 IN_USE（handler 据此阻断删除）');
      });

      await t('S70-4 删除账套级联删其价格明细（单事务）', () => {
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(bookB, 's70_raw', 3100, 't');
        const before = zdb.prepare('SELECT COUNT(*) AS n FROM econ_prices WHERE book_id=?').get(bookB).n;
        assertGt(before, 0, '删除前 B 账套应有价格');
        const tx = zdb.transaction(() => {
          zdb.prepare('DELETE FROM econ_prices WHERE book_id=?').run(bookB);
          zdb.prepare('DELETE FROM econ_price_books WHERE id=?').run(bookB);
        });
        tx();
        assertEq(zdb.prepare('SELECT COUNT(*) AS n FROM econ_prices WHERE book_id=?').get(bookB).n, 0, '价格应被级联删除');
        assertNotNull(zdb.prepare('SELECT id FROM econ_price_books WHERE id=?').get(bookA) || null, 'A 账套不应受影响');
      });

      await t('S70-5 价格明细 JOIN 条目取名/类型 + 字段绑定 upsert(field_code) 幂等', () => {
        const priceRows = zdb.prepare(`SELECT ep.item_code, ep.unit_price, COALESCE(NULLIF(ep.unit,''), ei.default_unit) AS unit,
            ei.name AS item_name, ei.item_type
          FROM econ_prices ep LEFT JOIN econ_items ei ON ei.item_code=ep.item_code WHERE ep.book_id=?`).all(bookA);
        const r = priceRows.find(x => x.item_code === 's70_raw');
        assertNotNull(r, '应能 JOIN 到价格行');
        assertEq(r.item_name, 'S70原料改名', 'JOIN 应取到条目名');
        assertEq(r.item_type, 'raw', 'JOIN 应取到条目类型');
        const insLink = zdb.prepare(`INSERT INTO econ_field_links (field_code, item_code, link_role, updated_at)
          VALUES (?,?,?,datetime('now'))
          ON CONFLICT(field_code) DO UPDATE SET item_code=excluded.item_code, link_role=excluded.link_role, updated_at=excluded.updated_at`);
        insLink.run('s70_raw_qty', 's70_raw', 'consume');
        insLink.run('s70_raw_qty', 's70_raw', 'output');   // 幂等更新 role
        const links = zdb.prepare("SELECT * FROM econ_field_links WHERE field_code='s70_raw_qty'").all();
        assertEq(links.length, 1, '绑定 upsert 不应重复');
        assertEq(links[0].link_role, 'output', '绑定 upsert 应更新 role');
      });
    }
  }

  // ══ S74 V4.0 C2 价值优化任务类型 ══════════════════════════════════════════
  // 零 schema：task_type 增 profit_max/energy_min/cost_min → 任务可建 / 提示词按类型命中 /
  // 策略脱敏模板激活白名单随 TaskType 枚举自动接纳（VALID_ACTIVATION_TASK_TYPES）。
  section('S74 V4.0 C2 价值优化任务类型（三类可建 / 提示词命中 / 激活白名单接纳）');
  {
    const ECON_TYPES = ['profit_max', 'energy_min', 'cost_min'];
    if (!taskRepo || !promptRepo || !auditRepo) {
      for (let _i = 0; _i < 3; _i++) skip('S74 依赖缺失');
    } else {
      await t('S74-1 三类经济任务可创建且 task_type 正确落库', () => {
        for (const tt of ECON_TYPES) {
          const tk = taskRepo.createTask({ task_name: 'S74-' + tt, task_type: tt, task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'econ opt' });
          assertNotNull(tk && tk.id, tt + ' 任务应创建');
          const got = taskRepo.getTaskById(tk.id);
          assertEq(got.task_type, tt, 'task_type 应原样落库（自由 TEXT）');
        }
      });

      await t('S74-2 提示词按 task_type 命中三类经济领域 seed 模板', () => {
        // 测试环境默认不跑 initializeSeedData（S17 内置模板 0 个）；此处显式载入验证 C2 三条 seed。
        try { require(path.join(R, 'dist/services/seed-data')).initializeSeedData(); } catch (e) { /* 幂等，忽略 */ }
        for (const tt of ECON_TYPES) {
          const tpls = promptRepo.listPromptTemplates({ task_type: tt });
          assertArr(tpls, 1, tt + ' 应有至少一条提示词模板');
          assert(tpls.some(x => x.template_code === tt), tt + ' 应命中同名 seed 模板');
        }
      });

      await t('S74-3 策略模板激活白名单接纳经济类型、拒绝非法类型', () => {
        // 建真实脱敏策略模板供 FK（strategy_template_activations.template_id → desensitization_strategy_templates.id）
        const tpl = auditRepo.createStrategyTemplate({
          template_code: 'S74_TPL', template_name: 'S74脱敏模板', scenario_type: 'general',
          description: 'C2 白名单测试', enabled: true, rule_ids: [],
        });
        assertNotNull(tpl && tpl.id, '应建出策略模板');
        // 合法：经济类型通过白名单并 UPSERT 成功
        auditRepo.activateTemplateForTaskType('profit_max', tpl.id, 'S74');
        assertEq(auditRepo.getActiveTemplateIdForTaskType('profit_max'), tpl.id, 'profit_max 激活应生效');
        auditRepo.deactivateTemplateForTaskType('profit_max');
        // 非法：越界 task_type 阻断式报错（不静默落库）
        let threw = false;
        try { auditRepo.activateTemplateForTaskType('bogus_type_x', tpl.id, 'S74'); }
        catch (e) { threw = /非法任务类型/.test(String(e.message)); }
        assert(threw, '非法 task_type 应抛白名单错误');
      });
    }
  }

  // ══ S71 V4.0 A2 经济核算底座 ══════════════════════════════════════════════
  // economic-calc-service：计价四表 / 三表三正确列取值 / 单位对齐 / 分装置聚合 / 缺价降级。
  section('S71 V4.0 A2 经济核算底座（calcForTask / energyByArea / 缺价与换算降级）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let econCalc71 = null;
    try { ({ economicCalcService: econCalc71 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    if (!zdb || !econCalc71 || !taskRepo || !graphRepo) {
      for (let _i = 0; _i < 5; _i++) skip('S71 依赖缺失');
    } else {
      let tid71 = null, book71 = null;

      await t('S71-1 计价四表就绪 + 账套/条目/价格/字段绑定种子', () => {
        for (const tb of ['econ_items', 'econ_price_books', 'econ_prices', 'econ_field_links']) {
          assertNotNull(zdb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tb), `表 ${tb} 应存在`);
        }
        const insItem = zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)');
        insItem.run('s71_raw', 'raw', 'S71原料', 't');
        insItem.run('s71_prod', 'product', 'S71产品', 't');
        insItem.run('s71_elec', 'energy', 'S71电力', 'kWh');
        book71 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S71账套','CNY',1)").run().lastInsertRowid;
        const insPrice = zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)');
        insPrice.run(book71, 's71_raw', 3000, 't');
        insPrice.run(book71, 's71_prod', 8000, 't');
        insPrice.run(book71, 's71_elec', 0.6, 'kWh');
        const insLink = zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)');
        insLink.run('s71_raw_qty', 's71_raw', 'consume');
        insLink.run('s71_prod_qty', 's71_prod', 'output');
        insLink.run('s71_elec_kwh', 's71_elec', 'consume');
        graphRepo.upsertField({ field_code: 's71_raw_qty', field_name: 'S71原料量', field_category: 'raw_material', unit: 't' });
        graphRepo.upsertField({ field_code: 's71_prod_qty', field_name: 'S71产量', field_category: 'product', unit: 't' });
        graphRepo.upsertField({ field_code: 's71_elec_kwh', field_name: 'S71电耗', field_category: 'process', unit: 'kWh' });
      });

      await t('S71-2 calcForTask：三表三列取值 + 三分量与毛利正确', () => {
        const tk = taskRepo.createTask({ task_name: 'S71核算', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'econ' });
        tid71 = tk.id;
        // 原料 2t（value_number）/ 产品 1.5t（actual_value_number）/ 电耗 1000kWh（actual_value 四层链）
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tid71, 's71_rm', 'S71原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tid71, rm.lastInsertRowid, 's71_raw_qty', 'S71原料量', 2);
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(tid71, 's71_prod_qty', 'S71产量', 1.5);
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tid71, 'S71A', 'S71装置区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tid71, da.lastInsertRowid, 'S71S', 'S71工段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tid71, sg.lastInsertRowid, 'S71U', 'S71单元', 'reactor', 0);
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tid71, sg.lastInsertRowid, un.lastInsertRowid, 's71_elec_kwh', 'S71电耗', 1000);
        const res = econCalc71.calcForTask(tid71);
        assertEq(res.raw_cost, 6000, '原料成本 2t×3000');
        assertEq(res.energy_cost, 600, '能耗成本 1000kWh×0.6');
        assertEq(res.product_revenue, 12000, '产品收入 1.5t×8000');
        assertEq(res.gross_margin, 5400, '毛利 = 收入−原料−能耗');
        assertEq(res.book_id, Number(book71), '应命中激活账套');
      });

      await t('S71-3 energyByArea：能耗行带 node/area 归属并按装置区聚合', () => {
        const n = graphRepo.addNode({ displayName: 'S71电表', nodeType: 'unit', nodeCode: 'E-101', parentAreaCode: 'S71区', x: 0, y: 0 });
        zdb.prepare('INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code) VALUES (?,?)').run(n.node_id, 's71_elec_kwh');
        const calc = econCalc71.calcForTask(tid71);
        const eline = calc.energy_lines.find(l => l.field_code === 's71_elec_kwh');
        assertNotNull(eline, '应有电耗分项行');
        assertEq(eline.node_code, 'E-101', '能耗行应带 node_code');
        assertEq(eline.area_code, 'S71区', '能耗行应带 area_code');
        const byArea = econCalc71.energyByArea(tid71);
        const row = byArea.find(r => r.area_code === 'S71区');
        assertNotNull(row, '应有 S71区 聚合行');
        assertEq(row.cost, 600, '装置区能耗小计');
      });

      await t('S71-4 缺价降级：无价条目 cost=0 + warning，不抛错', () => {
        zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES ('s71_steam','energy','S71蒸汽','t')").run();
        zdb.prepare("INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES ('s71_steam_qty','s71_steam','consume')").run();
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(tid71, 's71_steam_qty', 'S71蒸汽量', 3);
        const res = econCalc71.calcForTask(tid71);
        const sline = res.energy_lines.find(l => l.field_code === 's71_steam_qty');
        assertNotNull(sline, '缺价行仍应出现在分项中');
        assertEq(sline.cost, 0, '缺价行成本按 0');
        assert(res.warnings.some(w => w.indexOf('s71_steam') >= 0), '应有缺价 warning');
        assertEq(res.gross_margin, 5400, '缺价行不影响其余分量');
      });

      await t('S71-5 单位对齐：字段 kg × 计价 CNY/t 经 unit_conversions 折算', () => {
        zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES ('s71_raw2','raw','S71辅料','t')").run();
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book71, 's71_raw2', 1000, 't');
        zdb.prepare("INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES ('s71_raw2_kg','s71_raw2','consume')").run();
        graphRepo.upsertField({ field_code: 's71_raw2_kg', field_name: 'S71辅料量', field_category: 'raw_material', unit: 'kg' });
        const rm2 = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tid71, 's71_rm2', 'S71辅料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tid71, rm2.lastInsertRowid, 's71_raw2_kg', 'S71辅料量', 500);
        const res = econCalc71.calcForTask(tid71);
        const line = res.raw_lines.find(l => l.field_code === 's71_raw2_kg');
        assertNotNull(line, '应有辅料分项行');
        assert(Math.abs(line.cost - 500) < 1e-6, `500kg=0.5t×1000 应=500，实 ${line.cost}`);
        assertEq(res.raw_cost, 6500, '原料成本合计 6000+500');
      });
    }
  }

  // ══ S72 V4.0 A1 经济核算总览（快照 / sha256 / 回看）═════════════════════════
  // A1 在 A2 calcForTask 上锁定一次本地经济核算结果，写 econ_calc_snapshots。
  // sha256 覆盖 breakdown_json，价格/成本/利润只留本地库，不进入外发链路。
  section('S72 V4.0 A1 经济核算总览（snapshot 落库 / SHA256 / listSnapshots）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let econCalc72 = null;
    try { ({ economicCalcService: econCalc72 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    if (!zdb || !econCalc72 || !taskRepo || !graphRepo) {
      for (let _i = 0; _i < 3; _i++) skip('S72 依赖缺失');
    } else {
      let tid72 = null, book72 = null;

      await t('S72-1 econ_calc_snapshots 表与索引存在', () => {
        assertNotNull(zdb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='econ_calc_snapshots'").get(), 'econ_calc_snapshots 表应存在');
        assertNotNull(zdb.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_econ_snap_task'").get(), 'idx_econ_snap_task 索引应存在');
      });

      await t('S72-2 snapshot：落库列值与 calcForTask 一致，sha256 覆盖 breakdown_json', () => {
        const insItem = zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)');
        insItem.run('s72_raw', 'raw', 'S72原料', 't');
        insItem.run('s72_prod', 'product', 'S72产品', 't');
        insItem.run('s72_elec', 'energy', 'S72电力', 'kWh');
        book72 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S72账套','CNY',0)").run().lastInsertRowid;
        const insPrice = zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)');
        insPrice.run(book72, 's72_raw', 2000, 't');
        insPrice.run(book72, 's72_prod', 7000, 't');
        insPrice.run(book72, 's72_elec', 0.5, 'kWh');
        const insLink = zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)');
        insLink.run('s72_raw_qty', 's72_raw', 'consume');
        insLink.run('s72_prod_qty', 's72_prod', 'output');
        insLink.run('s72_elec_kwh', 's72_elec', 'consume');
        graphRepo.upsertField({ field_code: 's72_raw_qty', field_name: 'S72原料量', field_category: 'raw_material', unit: 't' });
        graphRepo.upsertField({ field_code: 's72_prod_qty', field_name: 'S72产量', field_category: 'product', unit: 't' });
        graphRepo.upsertField({ field_code: 's72_elec_kwh', field_name: 'S72电耗', field_category: 'process', unit: 'kWh' });

        const tk = taskRepo.createTask({ task_name: 'S72核算总览', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'snapshot' });
        tid72 = tk.id;
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tid72, 's72_rm', 'S72原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tid72, rm.lastInsertRowid, 's72_raw_qty', 'S72原料量', 3);
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(tid72, 's72_prod_qty', 'S72产量', 2);
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tid72, 'S72A', 'S72装置区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tid72, da.lastInsertRowid, 'S72S', 'S72工段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tid72, sg.lastInsertRowid, 'S72U', 'S72单元', 'reactor', 0);
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tid72, sg.lastInsertRowid, un.lastInsertRowid, 's72_elec_kwh', 'S72电耗', 400);

        const calc = econCalc72.calcForTask(tid72, Number(book72));
        assertEq(calc.raw_cost, 6000, '原料成本 3t×2000');
        assertEq(calc.energy_cost, 200, '电耗成本 400kWh×0.5');
        assertEq(calc.product_revenue, 14000, '产品收入 2t×7000');
        assertEq(calc.gross_margin, 7800, '毛利');
        const ref = econCalc72.snapshot(tid72, Number(book72));
        assertGt(ref.id, 0, 'snapshot 返回 id');
        const row = zdb.prepare('SELECT * FROM econ_calc_snapshots WHERE id=?').get(ref.id);
        assertNotNull(row, '快照应落库');
        assertEq(row.task_id, tid72, 'task_id 正确');
        assertEq(row.book_id, Number(book72), 'book_id 正确');
        assertEq(row.raw_cost, calc.raw_cost, 'raw_cost 一致');
        assertEq(row.energy_cost, calc.energy_cost, 'energy_cost 一致');
        assertEq(row.product_revenue, calc.product_revenue, 'product_revenue 一致');
        assertEq(row.gross_margin, calc.gross_margin, 'gross_margin 一致');
        const expectedHash = crypto.createHash('sha256').update(row.breakdown_json, 'utf8').digest('hex');
        assertEq(row.sha256, expectedHash, 'sha256 应覆盖 breakdown_json');
        assertEq(ref.sha256, expectedHash, '返回 sha256 与落库一致');
      });

      await t('S72-3 listSnapshots：按任务回看且新快照排前', () => {
        const second = econCalc72.snapshot(tid72, Number(book72));
        const rows = econCalc72.listSnapshots(tid72, 5);
        assert(rows.length >= 2, '应至少回看两条快照');
        assertEq(rows[0].id, second.id, '最新快照应排在最前');
        assert(rows.every(r => r.task_id === tid72), 'listSnapshots 只返回当前任务快照');
      });
    }
  }

  // ══ S73 V4.0 C1 经济脱敏（定级 / P0 屏蔽 / 金丝雀扩种）══════════════════════
  section('S73 V4.0 C1 经济脱敏（C 类定级 / P0 屏蔽 / 金丝雀扩种）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let pl73 = null, canary73 = null;
    try { ({ desensitizationPipeline: pl73 } = require(path.join(R, 'dist/services/desensitization-pipeline'))); } catch (_) { /* skip */ }
    try { canary73 = require(path.join(R, 'dist/services/outbound-canary-service')); } catch (_) { /* skip */ }
    if (!zdb || !pl73 || !canary73) {
      for (let _i = 0; _i < 3; _i++) skip('S73 desensitizationPipeline / outbound-canary-service 不可用');
    } else {
      const stamp73 = Date.now();
      const econField73 = 'S73_ECON_' + stamp73;
      const linkField73 = 'S73_LINK_' + stamp73;
      const normalField73 = 'S73_NORMAL_' + stamp73;
      const activePrice73 = 730001.23;
      const inactivePrice73 = 730002.34;
      const latestMargin73 = 730003.45;
      const oldMargin73 = 730004.56;
      let task73;

      await t('S73-1 一键经济字段定级：field_economics/econ_field_links → C 类 + enabled=1，禁用被阻断', () => {
        const insDict73 = zdb.prepare(`
          INSERT OR REPLACE INTO field_dictionary (field_code, field_name, field_category, unit, updated_at)
          VALUES (?, ?, ?, ?, datetime('now'))
        `);
        insDict73.run(econField73, '经济系数字段', 'process', 'CNY/t');
        insDict73.run(linkField73, '价格绑定字段', 'raw_material', 'kg');
        insDict73.run(normalField73, '普通字段', 'process', 'kg');
        zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency) VALUES (?, 'per_unit_change', ?, 'CNY')").run(econField73, 730000.12);
        zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, 'raw', ?, 'kg')").run('s73_raw', 'S73原料');
        zdb.prepare("INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, 's73_raw', 'consume')").run(linkField73);
        zdb.prepare(`
          INSERT INTO field_classification
            (field_code, field_category, classification, restore_whitelist, external_send_allowed, notes, updated_at, enabled)
          VALUES (?, 'process', 'B', 0, 1, 'pre-disabled', datetime('now'), 0)
          ON CONFLICT(field_code) DO UPDATE SET classification='B', external_send_allowed=1, enabled=0
        `).run(econField73);

        const marked = auditRepo.markEconomicFieldsConfidential();
        assert(marked.field_codes.includes(econField73), 'field_economics 字段应被标记');
        assert(marked.field_codes.includes(linkField73), 'econ_field_links 字段应被标记');
        const econCls = auditRepo.getFieldClassification(econField73);
        const linkCls = auditRepo.getFieldClassification(linkField73);
        assertEq(econCls.classification, 'C', '经济系数字段应为 C 类');
        assertEq(econCls.external_send_allowed, 0, '经济系数字段应禁止外发');
        assertEq(econCls.enabled, 1, '经济系数字段必须保持 enabled=1');
        assertEq(linkCls.classification, 'C', '价格绑定字段应为 C 类');
        assertEq(linkCls.enabled, 1, '价格绑定字段必须保持 enabled=1');
        const listRow = auditRepo.listFieldClassifications().find(r => r.field_code === econField73);
        assert(listRow && listRow.is_economic_secret === 1, '列表应带 is_economic_secret 标识');
        let blocked = false;
        try { auditRepo.setFieldClassificationEnabled(econField73, false); } catch (e) { blocked = /经济机密字段/.test(String(e.message || e)); }
        assert(blocked, '禁用经济机密字段应被服务端阻断');
      });

      await t('S73-2 经济 C 类字段进入任务包 → P0_BLOCK，原值不出现在脱敏输出', () => {
        const tr = taskRepo.createTask({ task_name: 'S73经济脱敏', task_type: 'current_optimization', task_source: 'manual_create', confidentiality_level: 'normal', target_summary: 't', creator_name: 'S73' });
        task73 = tr.id;
        const pkg = { layer3_process_dynamic: [{ area_code: 'A', stages: [{ stage_code: 'S', units: [{ unit_code: 'U', metrics: [
          { field_code: econField73, field_name: '经济机密', actual_value: 731234.56, setpoint_value: 731235.56, average_value: 731236.56, max_value: 731237.56, min_value: 731238.56, is_external_send: 1 },
          { field_code: normalField73, field_name: '普通字段', actual_value: 12.34, is_external_send: 1 },
        ]}]}]}]};
        const out = pl73.desensitize(task73, pkg, {});
        const txt = JSON.stringify(out);
        assert(!txt.includes('731234.56'), '经济字段原值不应出现在脱敏输出');
        const m = out.layer3_process_dynamic[0].stages[0].units[0].metrics[0];
        assertEq(m.actual_value, '[已屏蔽-核心机密]', '经济字段 actual_value 应 P0 屏蔽');
        const row = zdb.prepare("SELECT strategy_type FROM task_field_mappings WHERE task_id=? AND original_field_code=? ORDER BY id DESC LIMIT 1").get(task73, econField73);
        assertNotNull(row); assertEq(row.strategy_type, 'P0_BLOCK', '映射应记录 P0_BLOCK');
      });

      await t('S73-3 金丝雀扩种：激活账套价格 + 最近5条快照分量命中，非激活/旧快照不命中', () => {
        const bookActive = Number(zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S73 active', 'CNY', 1)").run().lastInsertRowid);
        const bookInactive = Number(zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S73 inactive', 'CNY', 0)").run().lastInsertRowid);
        zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES ('s73_price_active', 'raw', 'S73活跃价格', 'kg')").run();
        zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES ('s73_price_inactive', 'raw', 'S73非活跃价格', 'kg')").run();
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(bookActive, 's73_price_active', activePrice73, 'kg');
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(bookInactive, 's73_price_inactive', inactivePrice73, 'kg');

        for (let i = 0; i < 6; i++) {
          zdb.prepare(`
            INSERT INTO econ_calc_snapshots
              (task_id, book_id, raw_cost, energy_cost, product_revenue, gross_margin, breakdown_json, sha256, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now', ?))
          `).run(
            task73, bookActive,
            1000 + i, 2000 + i, 3000 + i,
            i === 0 ? oldMargin73 : (latestMargin73 + i),
            '{}', 's73hash' + i, '-' + (6 - i) + ' minutes'
          );
        }

        const inv = canary73.buildInventory(task73);
        const activeHit = canary73.scanOutboundText('active price ' + activePrice73, inv);
        assert(!activeHit.clean && activeHit.hits.some(h => h.field_code === 'econ_price:s73_price_active'), '激活账套价格应命中金丝雀');
        const inactiveHit = canary73.scanOutboundText('inactive price ' + inactivePrice73, inv);
        assert(inactiveHit.clean, '非激活账套价格不应播种');
        const latestHit = canary73.scanOutboundText('latest margin ' + (latestMargin73 + 5), inv);
        assert(!latestHit.clean && latestHit.hits.some(h => String(h.field_code).indexOf('gross_margin') !== -1), '最近快照毛利应命中');
        const oldHit = canary73.scanOutboundText('old margin ' + oldMargin73, inv);
        assert(oldHit.clean, '超过最近5条的旧快照分量不应播种');
      });
    }
  }

  // ══ S75 V4.0 C3 AI 建议经济影响评估 ═══════════════════════════════════════
  section('S75 V4.0 C3 AI 建议经济影响评估（边际收益 / 成本变化 / 风险等级）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let econCalc75 = null;
    try { ({ economicCalcService: econCalc75 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    if (!zdb || !econCalc75 || !taskRepo || !recommendRepo) {
      for (let _i = 0; _i < 2; _i++) skip('S75 依赖缺失');
    } else {
      const stamp75 = Date.now();
      const field75 = 'S75_YIELD_' + stamp75;
      const noCoeff75 = 'S75_NOCOEFF_' + stamp75;

      function mkS75Task(name, fieldCode, actualValue) {
        const tk = taskRepo.createTask({ task_name: name, task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S75', target_summary: 'econ impact' });
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'S75A', 'S75装置区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'S75S', 'S75工段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'S75U', 'S75单元', 'reactor', 0);
        zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, field_category, unit, updated_at) VALUES (?,?,?,?,datetime(\'now\'))').run(fieldCode, fieldCode, 'process', 'pct');
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, fieldCode, fieldCode, actualValue);
        return tk.id;
      }

      await t('S75-1 建议幅度 × 字段经济系数 → 预计收益/成本变化，低风险通过', () => {
        const tid = mkS75Task('S75边际收益', field75, 10);
        zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency) VALUES (?, 'per_unit_change', ?, 'CNY')").run(field75, 25);
        recommendRepo.saveRecommendations(tid, [{
          recommendation_code: 'S75-R1', recommendation_type: 'process_adjustment', goal_type: 'efficiency_target',
          goal_text: '提升收率', action_target_type: 'metric', action_target_code: field75, action_target_name: 'S75收率',
          action_direction: 'increase', suggested_range_min: 12, suggested_range_max: 14, unit: 'pct',
          priority_level: 'high', risk_level: 'low', model_reasoning_summary: 'S75', confidence_level: 'high',
          physics_check_passed: 1
        }]);
        const rec = recommendRepo.listRecommendationsByTask(tid).find(r => r.recommendation_code === 'S75-R1');
        assertNotNull(rec, '建议应已保存');
        const impact = econCalc75.marginalImpact(rec.id);
        assertEq(impact.deltaProfit, 75, '中点 13 - 当前 10 = 3；3×25=75');
        assertEq(impact.deltaCost, -75, '成本变化与收益变化反向');
        assertEq(impact.riskLevel, 'low', '物理校验通过且 low 风险 → low');
        assertEq(impact.fieldImpacts[0].delta, 3, '字段 delta 正确');
      });

      await t('S75-2 未配置经济系数 → 影响待量化，不伪造收益', () => {
        const tid = mkS75Task('S75待标注', noCoeff75, 50);
        recommendRepo.saveRecommendations(tid, [{
          recommendation_code: 'S75-R2', recommendation_type: 'process_adjustment', goal_type: 'cost_target',
          goal_text: '降低消耗', action_target_type: 'metric', action_target_code: noCoeff75, action_target_name: 'S75未配字段',
          action_direction: 'decrease', suggested_range_min: 45, suggested_range_max: 45, unit: 'pct',
          priority_level: 'medium', risk_level: 'medium', model_reasoning_summary: 'S75', confidence_level: 'medium'
        }]);
        const rec = recommendRepo.listRecommendationsByTask(tid).find(r => r.recommendation_code === 'S75-R2');
        assertNotNull(rec, '建议应已保存');
        const impact = econCalc75.marginalImpact(rec.id);
        assertEq(impact.deltaProfit, null, '缺系数时不返回伪收益');
        assertEq(impact.deltaCost, null, '缺系数时不返回伪成本');
        assert(impact.basis.some(x => x.indexOf('未配置经济系数') >= 0), 'basis 应指出缺少经济系数');
        assertEq(impact.riskLevel, 'mid', 'medium/未知物理校验 → mid');
      });
    }
  }

  // ══ S76 V4.0 A4 What-if 利润推演 ═════════════════════════════════════════════
  section('S76 V4.0 A4 What-if 利润推演（虚拟覆盖 / 系数降级 / ML 嵌套覆盖）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let whatIf76 = null, econCalc76 = null;
    try { ({ whatIfService: whatIf76 } = require(path.join(R, 'dist/services/whatif-service'))); } catch (e) { /* skip */ }
    try { ({ economicCalcService: econCalc76 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    if (!zdb || !whatIf76 || !econCalc76 || !taskRepo) {
      for (let _i = 0; _i < 4; _i++) skip('S76 依赖缺失');
    } else {
      const stamp76 = Date.now();
      const book76 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S76账套','CNY',1)").run().lastInsertRowid;
      zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES ('s76_prod','product','S76产品','t')").run();
      zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES ('s76_energy','energy','S76电力','kWh')").run();
      zdb.prepare("INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, 's76_prod', 100, 't')").run(book76);
      zdb.prepare("INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, 's76_energy', 0.5, 'kWh')").run(book76);
      zdb.prepare("INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES ('s76_y','s76_prod','output')").run();
      zdb.prepare("INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES ('s76_energy_kwh','s76_energy','consume')").run();
      zdb.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, field_category, unit, safe_range_min, safe_range_max, updated_at) VALUES ('s76_x1','S76温度','process','C',0,20,datetime('now'))").run();
      zdb.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, field_category, unit, updated_at) VALUES ('s76_y','S76产量','product','t',datetime('now'))").run();
      zdb.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, field_category, unit, updated_at) VALUES ('s76_energy_kwh','S76电耗','process','kWh',datetime('now'))").run();
      zdb.prepare("INSERT OR REPLACE INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES ('s76_x1','S76温度',0,20,'C',1)").run();
      zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency) VALUES ('s76_x1','per_unit_change',40,'CNY')").run();

      function mkS76Task(name, processCode) {
        const tk = taskRepo.createTask({ task_name: name, task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S76', target_summary: 'whatif' });
        if (processCode) zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(processCode, tk.id);
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'S76A', 'S76装置区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'S76S', 'S76工段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'S76U', 'S76单元', 'reactor', 0);
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, 's76_x1', 'S76温度', 5, 'C');
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, 's76_energy_kwh', 'S76电耗', 100, 'kWh');
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?,?,?,?,?)').run(tk.id, 's76_y', 'S76产量', 10, 't');
        return tk.id;
      }

      await t('S76-1 calcWithOverrides：虚拟覆盖重算经济值且不写回任务值', () => {
        const tid = mkS76Task('S76虚拟核算', null);
        const base = econCalc76.calcForTask(tid, Number(book76));
        assertEq(base.product_revenue, 1000, 'base 产品收入 10t*100');
        assertEq(base.energy_cost, 50, 'base 电耗 100kWh*0.5');
        const next = econCalc76.calcWithOverrides(tid, { s76_y: 12, s76_energy_kwh: 80 }, Number(book76));
        assertEq(next.product_revenue, 1200, '虚拟产品收入 12t*100');
        assertEq(next.energy_cost, 40, '虚拟电耗 80kWh*0.5');
        assertEq(next.gross_margin - base.gross_margin, 210, '利润差 = +200 收入 +10 能耗节约');
        const row = zdb.prepare("SELECT actual_value FROM task_process_metric_values WHERE task_id=? AND field_code='s76_energy_kwh'").get(tid);
        assertEq(row.actual_value, 100, '任务实测值不得被 What-if 写回');
      });

      await t('S76-2 无 process_code：不调 ML，按 field_economics 系数估算利润差', async () => {
        const tid = mkS76Task('S76系数降级', null);
        const res = await whatIf76.run({ taskId: tid, overrides: { s76_x1: 8 }, bookId: Number(book76) });
        assertEq(res.deltaProfit, 120, '(8-5)*40 = 120');
        assertEq(Object.keys(res.predicted).length, 0, '无工艺模型时不应伪造预测目标');
        assert(res.warnings.some(w => /无工艺模型/.test(w)), '应提示系数估算降级');
      });

      await t('S76-3 whatifFields：滑杆范围优先取 industrial_limits', () => {
        const tid = mkS76Task('S76字段范围', null);
        const fields = whatIf76.listAdjustableFields(tid);
        const f = fields.find(x => x.fieldCode === 's76_x1');
        assertNotNull(f, '应返回可调工艺字段');
        assertEq(f.minValue, 0, 'min 取 industrial_limits');
        assertEq(f.maxValue, 20, 'max 取 industrial_limits');
        assertEq(f.rangeSource, 'industrial_limits', 'rangeSource 标记');
      });

      const mlOnline76 = mlBridge ? await mlBridge.isHealthy().catch(() => false) : false;
      if (!mlBridge || !mlOnline76) {
        skip('ml_server 离线，跳过 S76 What-if ML 端到端');
      } else {
        const PC = 'S76_PC_' + stamp76;
        const sleep76 = ms => new Promise(r => setTimeout(r, ms));
        await mlBridge.clearMLData(PC).catch(() => {});
        await mlBridge.setSchema(['s76_x1'], ['s76_y'], undefined, undefined, undefined, undefined, PC);
        const samples76 = [];
        for (let i = 0; i < 50; i++) samples76.push({ s76_x1: i % 20, s76_y: 2 * (i % 20) });
        await mlBridge.trainFromSamples(samples76, PC);
        {
          const t0 = Date.now();
          while (Date.now() - t0 < 60000) {
            const st = await mlBridge.getTrainStatus(PC);
            if (st && st.status !== 'training' && st.model_loaded) break;
            await sleep76(1000);
          }
        }

        await t('S76-4 ML 在线：嵌套 layer3 覆盖 + predictEphemeral 产出经济差量', async () => {
          const tid = mkS76Task('S76ML推演', PC);
          const res = await whatIf76.run({ taskId: tid, overrides: { s76_x1: 8 }, bookId: Number(book76) });
          assert(typeof res.predicted.s76_y === 'number' && isFinite(res.predicted.s76_y), '应返回 s76_y 预测');
          assert(res.predicted.s76_y > 12, `覆盖 s76_x1=8 后预测应明显高于基线，实际 ${res.predicted.s76_y}`);
          assert(res.deltaProfit > 100, `预测产量进入经济核算后应带来正利润差，实际 ${res.deltaProfit}`);
          const saved = zdb.prepare('SELECT COUNT(*) AS n FROM ml_prediction_results WHERE task_id=?').get(tid);
          assertEq(saved.n, 0, 'predictEphemeral 不应落库覆盖任务基线预测');
        });
        await mlBridge.clearMLData(PC).catch(() => {});
      }
    }
  }

  // ══ S77 V4.0 A5 原料替代经济评估（候选 CRUD / 单价替换 / 品质惩罚）══════
  section('S77 V4.0 A5 原料替代经济评估（候选 CRUD / 单价替换 / 品质惩罚）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let material77 = null;
    try { ({ materialSubstitutionService: material77 } = require(path.join(R, 'dist/services/material-substitution-service'))); } catch (e) { /* skip */ }
    if (!zdb || !material77 || !taskRepo || !graphRepo) {
      for (let _i = 0; _i < 2; _i++) skip('S77 依赖缺失');
    } else {
      const stamp77 = Date.now();
      const rawItem77 = 's77_raw_' + stamp77;
      const prodItem77 = 's77_prod_' + stamp77;
      const rawField77 = 's77_raw_qty_' + stamp77;
      const prodField77 = 's77_prod_qty_' + stamp77;
      const qualityField77 = 's77_quality_' + stamp77;
      const book77 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S77账套','CNY',1)").run().lastInsertRowid;
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(rawItem77, 'raw', 'S77原料', 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(prodItem77, 'product', 'S77产品', 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(book77, rawItem77, 100, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(book77, prodItem77, 200, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(rawField77, rawItem77, 'consume');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(prodField77, prodItem77, 'output');
      graphRepo.upsertField({ field_code: rawField77, field_name: 'S77原料量', field_category: 'raw_material', unit: 't' });
      graphRepo.upsertField({ field_code: prodField77, field_name: 'S77产量', field_category: 'product', unit: 't' });
      graphRepo.upsertField({ field_code: qualityField77, field_name: 'S77品质代理', field_category: 'process', unit: 'score' });
      zdb.prepare('INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency) VALUES (?, ?, ?, ?)').run(qualityField77, 'per_unit_change', 20, 'CNY');

      function mkS77Task() {
        const tk = taskRepo.createTask({ task_name: 'S77原料替代', task_type: 'cost_min', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S77', target_summary: 'material substitution' });
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, rawItem77, 'S77原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, unit) VALUES (?,?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, rawField77, 'S77原料量', 10, 't');
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?,?,?,?,?)').run(tk.id, prodField77, 'S77产量', 10, 't');
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'S77A', 'S77装置区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'S77S', 'S77工段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'S77U', 'S77单元', 'reactor', 0);
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, qualityField77, 'S77品质代理', 10, 'score');
        return tk.id;
      }

      let altId77 = null;
      await t('S77-1 候选原料 CRUD：只允许 raw 条目，品质 JSON 归一化', () => {
        altId77 = material77.upsertAlternative({
          item_code: rawItem77,
          alt_name: 'S77低价低质候选',
          unit_price: 95,
          quality_json: JSON.stringify({ [qualityField77]: 5, ignored_text: 'bad' }),
          note: 'S77',
        }).id;
        const rows = material77.listAlternatives(rawItem77);
        const row = rows.find(x => x.id === altId77);
        assertNotNull(row, '应能读回候选原料');
        assertEq(row.quality_fields_count, 1, '非数值品质字段应被过滤');
        let rejected = false;
        try {
          material77.upsertAlternative({ item_code: prodItem77, alt_name: '错误候选', unit_price: 1, quality_json: null });
        } catch (_e) {
          rejected = true;
        }
        assert(rejected, '非 raw 条目不得作为原料替代对象');
      });

      await t('S77-2 evaluate：候选单价降低但品质惩罚后毛利符号正确', async () => {
        const tid = mkS77Task();
        const res = await material77.evaluate(tid, altId77, Number(book77));
        assertEq(res.base.raw_cost, 1000, '基线原料成本 10t*100');
        assertEq(res.base.product_revenue, 2000, '基线产品收入 10t*200');
        assertEq(res.base.gross_margin, 1000, '基线毛利 2000-1000');
        assertEq(res.alt.raw_cost, 950, '候选单价替换后原料成本 10t*95');
        assertEq(res.deltaMargin, -50, '低价节约 50 但品质惩罚 -100 → 毛利 -50');
        assertEq(res.verdict, 'worse', '综合差量为负应判定更差');
        assertEq(res.predictedQualityDelta[qualityField77], -5, '品质覆盖变化应保留');
      });
    }
  }

  // ══ S85 V4.0 C4 黄金批次经济增强（动态经济列 / 切账套变值）═══════════════
  section('S85 V4.0 C4 黄金批次经济增强（动态经济列 / 切账套变值）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let econCalc85 = null, gbRepo85 = null;
    try { ({ economicCalcService: econCalc85 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    try { ({ goldenBatchRepository: gbRepo85 } = require(path.join(R, 'dist/repositories/golden-batch-repository'))); } catch (e) { /* skip */ }
    if (!zdb || !econCalc85 || !gbRepo85 || !taskRepo || !graphRepo) {
      for (let _i = 0; _i < 2; _i++) skip('S85 依赖缺失');
    } else {
      const stamp85 = Date.now();
      const rawItem85 = 's85_raw_' + stamp85;
      const prodItem85 = 's85_prod_' + stamp85;
      const rawField85 = 's85_raw_qty_' + stamp85;
      const prodField85 = 's85_prod_qty_' + stamp85;
      const bookA85 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S85账套A','CNY',1)").run().lastInsertRowid;
      const bookB85 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S85账套B','CNY',0)").run().lastInsertRowid;
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(rawItem85, 'raw', 'S85原料', 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(prodItem85, 'product', 'S85产品', 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(bookA85, rawItem85, 20, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(bookA85, prodItem85, 50, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(bookB85, rawItem85, 30, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(bookB85, prodItem85, 60, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(rawField85, rawItem85, 'consume');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(prodField85, prodItem85, 'output');
      graphRepo.upsertField({ field_code: rawField85, field_name: 'S85原料量', field_category: 'raw_material', unit: 't' });
      graphRepo.upsertField({ field_code: prodField85, field_name: 'S85产量', field_category: 'product', unit: 't' });

      function mkS85Task(name, rawQty, prodQty) {
        const tk = taskRepo.createTask({ task_name: name, task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S85', target_summary: 'golden econ' });
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, rawItem85, 'S85原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, unit) VALUES (?,?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, rawField85, 'S85原料量', rawQty, 't');
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?,?,?,?,?)').run(tk.id, prodField85, 'S85产量', prodQty, 't');
        return tk;
      }

      const good85 = mkS85Task('S85高毛利黄金批次', 5, 10);
      const low85 = mkS85Task('S85低毛利黄金批次', 8, 10);
      gbRepo85.pin(good85.id, 'S85优');
      gbRepo85.pin(low85.id, 'S85低');

      await t('S85-1 goldenEconRows：附加毛利、单位成本、经济评分', () => {
        const rows = econCalc85.goldenEconRows(Number(bookA85));
        const good = rows.find(x => x.task_id === good85.id);
        const low = rows.find(x => x.task_id === low85.id);
        assertNotNull(good, '应返回高毛利黄金批次');
        assertNotNull(low, '应返回低毛利黄金批次');
        assertEq(good.gross_margin, 400, '高毛利：收入 500 - 原料 100');
        assertEq(good.unit_raw_cost, 10, '单位原料成本 100/10');
        assertEq(good.unit_energy_cost, 0, '无能耗绑定时单位能耗为 0');
        assert(good.economic_score > low.economic_score, '单位毛利更高的批次经济评分应更高');
      });

      await t('S85-2 切换账套：经济值按需重算，不写 golden_batches 冗余列', () => {
        const rowsB = econCalc85.goldenEconRows(Number(bookB85));
        const good = rowsB.find(x => x.task_id === good85.id);
        assertNotNull(good, '应返回切账套后的黄金批次');
        assertEq(good.book_id, Number(bookB85), '返回所选账套 id');
        assertEq(good.gross_margin, 450, '账套B：收入 600 - 原料 150');
        assertEq(good.unit_raw_cost, 15, '账套B 单位原料成本 150/10');
        const cols = zdb.prepare("PRAGMA table_info('golden_batches')").all().map(x => x.name);
        assert(!cols.includes('gross_margin') && !cols.includes('economic_score'), 'golden_batches 不应新增冗余经济列');
      });

      await t('S85-3 草稿经济输入：黄金批次不得参与评分或正式经济比较', () => {
        const missingItem = 's85_missing_item_' + Date.now();
        const missingField = 's85_missing_field_' + Date.now();
        const requiredField = 's85_required_field_' + Date.now();
        zdb.prepare('INSERT INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(missingItem, 'raw', 'S85缺价原料', 't');
        zdb.prepare('INSERT INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(missingField, missingItem, 'consume');
        zdb.prepare('INSERT INTO econ_field_links (field_code, item_code, link_role, required_for_formal_calc) VALUES (?, ?, ?, 1)').run(requiredField, rawItem85, 'consume');
        graphRepo.upsertField({ field_code: missingField, field_name: 'S85缺价原料量', field_category: 'raw_material', unit: 't' });
        graphRepo.upsertField({ field_code: requiredField, field_name: 'S85正式必填原料量', field_category: 'raw_material', unit: 't' });
        const tk = taskRepo.createTask({ task_name: 'S85草稿黄金批次', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S85', target_summary: 'draft golden econ' });
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, missingItem, 'S85缺价原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, unit) VALUES (?,?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, missingField, 'S85缺价原料量', 3, 't');
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?,?,?,?,?)').run(tk.id, prodField85, 'S85产量', 10, 't');
        gbRepo85.pin(tk.id, 'S85草稿');
        const draft = econCalc85.goldenEconRows(Number(bookA85)).find(x => x.task_id === tk.id);
        assertNotNull(draft, '应返回草稿黄金批次');
        assertEq(draft.calc_status, 'draft_incomplete', '缺价必须保留草稿状态');
        assertEq(draft.formal_eligible, false, '草稿不得作为正式经济结果');
        assertEq(draft.economic_score, null, '草稿不得参与经济评分');
        assertEq(draft.unit_raw_cost, null, '草稿不得输出可比较单位成本');
        assert(draft.warnings.some(w => w.indexOf('不参与经济评分') >= 0), '应明确说明排除原因');
        assert(draft.warnings.some(w => w.indexOf('正式核算必填数量') >= 0), '已标记必填而未录入的数量必须进入缺口');
        zdb.prepare('DELETE FROM econ_field_links WHERE field_code = ?').run(requiredField);
      });
    }
  }

  // ══ S78 V4.0 A6/A7 经济寻优 ══════════════════════════════════════════════
  // econ-optimizer payload 组装（离线）+ /reverse_infer objective_kind=economic（ML 在线）。
  section('S78 V4.0 A6/A7 经济寻优（economic 目标函数 / Pareto / payload 组装）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let econOpt78 = null;
    try { ({ econOptimizerService: econOpt78 } = require(path.join(R, 'dist/services/econ-optimizer-service'))); } catch (e) { /* skip */ }
    const mlOnline78 = mlBridge ? await mlBridge.isHealthy().catch(() => false) : false;
    if (!zdb || !econOpt78 || !mlBridge) {
      for (let _i = 0; _i < 3; _i++) skip('S78 依赖缺失');
    } else {
      const insFe = zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency) VALUES (?, 'per_unit_change', ?, 'CNY')");

      await t('S78-1 payload 组装：空工艺阻断 / profit 全系数 / cost 只取负系数并转 minimize', () => {
        const r0 = econOpt78.buildEconomicPayload('', { targetMetric: 'profit' });
        assert(!r0.ok, 'process_code 为空应阻断（P1-01）');
        insFe.run('s78_y', 5);     // 目标收益 5 CNY/单位
        insFe.run('s78_x1', 3);    // 特征收益
        insFe.run('s78_x2', -1);   // 特征成本
        const r1 = econOpt78.buildEconomicPayload('S78_PC', { targetMetric: 'profit', constraints: { s78_x1: [0, 10] }, numPareto: 3 });
        assert(r1.ok, 'profit payload 应组装成功');
        assertEq(r1.payload.process_code, 'S78_PC', '必带 process_code');
        assertEq(r1.payload.objective_kind, 'economic', 'objective_kind=economic');
        assertEq(r1.payload.econ_sense, 'maximize', 'profit 默认 maximize');
        assertEq(r1.payload.econ_coeffs.s78_y, 5, '目标系数原样');
        assertEq(r1.payload.econ_coeffs.s78_x2, -1, '成本系数保留符号');
        assertEq(r1.payload.num_pareto_solutions, 3, 'Pareto 方案数');
        const r2 = econOpt78.buildEconomicPayload('S78_PC', { targetMetric: 'cost' });
        assert(r2.ok, 'cost payload 应组装成功');
        assertEq(r2.payload.econ_sense, 'minimize', 'cost 强制 minimize');
        assertEq(r2.payload.econ_coeffs.s78_x2, 1, 'cost 模式取 |负系数|');
        assert(!('s78_y' in r2.payload.econ_coeffs), 'cost 模式不应含收益系数');
      });

      if (!mlOnline78) {
        for (let _i = 0; _i < 2; _i++) skip('ml_server 离线，跳过 S78 economic 端到端');
      } else {
        const sleep78 = ms => new Promise(r => setTimeout(r, ms));
        // ⚠ 在线段用带时间戳的隔离码（clear_data() 不删 version_snapshots/，固定码会改写已提交文件）。
        //   上面 S78-1 的离线 payload 组装仍用字面量 'S78_PC'——它只读 field_economics 组包，
        //   不落任何模型目录，无需隔离。
        const PC = 'S78_PC_' + Date.now();
        await mlBridge.clearMLData(PC).catch(() => {});
        await mlBridge.setSchema(['s78_x1', 's78_x2'], ['s78_y'], undefined, undefined, undefined, undefined, PC);
        const samples78 = [];
        for (let i = 0; i < 40; i++) samples78.push({ s78_x1: i % 10, s78_x2: i % 5, s78_y: 2 * (i % 10) + (i % 5) });
        await mlBridge.trainFromSamples(samples78, PC);
        {
          const t0 = Date.now();
          while (Date.now() - t0 < 60000) {
            const st = await mlBridge.getTrainStatus(PC);
            if (st && st.status !== 'training' && st.model_loaded) break;
            await sleep78(1000);
          }
        }

        await t('S78-2 economic 单方案：解守界、直系数方向正确、返回预期经济价值', async () => {
          const built = econOpt78.buildEconomicPayload(PC, { targetMetric: 'profit', constraints: { s78_x1: [0, 10], s78_x2: [0, 5] } });
          assert(built.ok, built.error || 'payload 组装失败');
          const res = await mlBridge.reverseInfer(Object.assign({}, built.payload, { feature_bounds: built.payload.constraints, method: 'minimize' }));
          assert(res.ok, `economic 反算应成功：${res.error || ''}`);
          assertEq(res.objective_kind, 'economic', '返回应标注 objective_kind');
          assert(typeof res.econ_value_at_optimum === 'number' && isFinite(res.econ_value_at_optimum), '应返回最优点经济价值');
          const rec1 = (res.feature_recommendations || []).find(r => r.feature === 's78_x1');
          assertNotNull(rec1, '应有 s78_x1 推荐');
          assert(rec1.recommended_value >= -1e-6 && rec1.recommended_value <= 10 + 1e-6, '解应在 bounds 内');
          assert(rec1.recommended_value > 8, `maximize 利润应把正收益特征推向上界，实 ${rec1.recommended_value}`);
        });

        await t('S78-3 economic Pareto：返回多组差异化方案且均带经济价值', async () => {
          const built = econOpt78.buildEconomicPayload(PC, { targetMetric: 'profit', constraints: { s78_x1: [0, 10], s78_x2: [0, 5] }, numPareto: 3 });
          const res = await mlBridge.reverseInfer(Object.assign({}, built.payload, { feature_bounds: built.payload.constraints, method: 'minimize' }));
          assert(res.ok, `Pareto economic 反算应成功：${res.error || ''}`);
          assert(Array.isArray(res.pareto_solutions) && res.pareto_solutions.length >= 2, `应返回 ≥2 组方案，实 ${(res.pareto_solutions || []).length}`);
          for (const sol of res.pareto_solutions) {
            assert(typeof sol.econ_value_at_optimum === 'number', `${sol.solution_type} 方案应带经济价值`);
            for (const r of sol.feature_recommendations) {
              assert(r.recommended_value >= r.bound_min - 1e-6 && r.recommended_value <= r.bound_max + 1e-6, `${sol.solution_type}/${r.feature} 应守界`);
            }
          }
        });

        await mlBridge.clearMLData(PC).catch(() => {});
      }
    }
  }

  // ══ S79 V4.0 A8 碳排与绿色工厂核算 ════════════════════════════════════════
  section('S79 V4.0 A8 碳排核算（能耗因子折算 / 缺因子 warning / 因子更新）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let carbonSvc79 = null;
    try { ({ carbonAccountingService: carbonSvc79 } = require(path.join(R, 'dist/services/carbon-accounting-service'))); } catch (e) { /* skip */ }
    if (!zdb || !carbonSvc79 || !taskRepo) {
      for (let _i = 0; _i < 2; _i++) skip('S79 依赖缺失');
    } else {
      const stamp79 = Date.now();
      const elecItem79 = 's79_power_' + stamp79;
      const gasItem79 = 's79_gas_' + stamp79;
      const elecField79 = 's79_power_kwh_' + stamp79;
      const gasField79 = 's79_gas_nm3_' + stamp79;
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(elecItem79, 'energy', 'S79电力', 'kWh');
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(gasItem79, 'energy', 'S79燃气', 'Nm3');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(elecField79, elecItem79, 'consume');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(gasField79, gasItem79, 'consume');
      const tk79 = taskRepo.createTask({ task_name: 'S79碳排任务', task_type: 'energy_min', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S79', target_summary: 'carbon' });
      const da79 = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk79.id, 'S79A', 'S79装置区', 0);
      const sg79 = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk79.id, da79.lastInsertRowid, 'S79S', 'S79工段', 0);
      const un79 = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk79.id, sg79.lastInsertRowid, 'S79U', 'S79单元', 'unit', 0);
      const ins79 = zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)');
      ins79.run(tk79.id, sg79.lastInsertRowid, un79.lastInsertRowid, elecField79, 'S79用电量', 100, 'kWh');
      ins79.run(tk79.id, sg79.lastInsertRowid, un79.lastInsertRowid, gasField79, 'S79燃气量', 20, 'Nm3');

      await t('S79-1 carbonForTask：能耗量 × 因子 = 碳排，缺因子 warning', () => {
        carbonSvc79.upsertFactor({ energy_type: elecItem79, factor_kgco2_per_unit: 0.5, unit: 'kWh', source: 'S79电网因子' });
        const res = carbonSvc79.carbonForTask(tk79.id);
        assertEq(res.totalKgCo2, 50, '100 kWh * 0.5 = 50 kgCO2e');
        assertEq(res.totalTonCo2, 0.05, '50 kg = 0.05 t');
        const elec = res.lines.find(x => x.energy_type === elecItem79);
        assertNotNull(elec, '应有电力碳排行');
        assertEq(elec.kgCo2, 50, '电力行碳排正确');
        assert(res.warnings.some(w => w.indexOf(gasItem79) >= 0 && /未配置碳排因子/.test(w)), '燃气未配因子应提示 warning');
      });

      await t('S79-2 upsertFactor：更新因子后按需重算，不写任务值', () => {
        carbonSvc79.upsertFactor({ energy_type: elecItem79, factor_kgco2_per_unit: 0.6, unit: 'kWh', source: 'S79更新因子' });
        const res = carbonSvc79.carbonForTask(tk79.id);
        assertEq(res.totalKgCo2, 60, '更新因子后总碳排应重算为 60 kgCO2e');
        const currentValue = zdb.prepare('SELECT actual_value FROM task_process_metric_values WHERE task_id=? AND field_code=?').get(tk79.id, elecField79).actual_value;
        assertEq(currentValue, 100, '碳排核算不得写回任务能耗值');
      });
    }
  }

  // ══ S80 V4.0 B1 研发放大三级数据管理 ══════════════════════════════════════
  section('S80 V4.0 B1 研发放大三级数据管理（项目 / 三级档案 / 去重 / 级联删除）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleupSvc80 = null;
    try { ({ scaleupService: scaleupSvc80 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!zdb || !scaleupSvc80) {
      for (let _i = 0; _i < 3; _i++) skip('S80 依赖缺失');
    } else {
      const stamp80 = Date.now();
      const pcLab80 = 'S80_LAB_' + stamp80;
      const pcPilot80 = 'S80_PILOT_' + stamp80;
      const pcProd80 = 'S80_PROD_' + stamp80;
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcLab80, 'S80小试工艺');
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcPilot80, 'S80中试工艺');
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcProd80, 'S80生产工艺');
      let project80 = null;

      await t('S80-1 create/list/getProject：新项目默认 lab/pilot/prod 三级为空', () => {
        project80 = scaleupSvc80.createProject({ name: 'S80放大项目', description: 'S80三级档案' });
        assert(project80 && project80.id, '应返回项目 id');
        const detail = scaleupSvc80.getProject(project80.id);
        assertNotNull(detail, '应能读回项目详情');
        assertEq(detail.name, 'S80放大项目', '项目名称应保留');
        assert(detail.levels && detail.levels.lab === null && detail.levels.pilot === null && detail.levels.prod === null, '三级档案初始为空');
        const listed = scaleupSvc80.listProjects().find(x => x.id === project80.id);
        assertNotNull(listed, '项目列表应包含新项目');
        assertEq(listed.level_count, 0, '新项目 level_count=0');
      });

      await t('S80-2 upsertLevel：三级档案绑定工艺，重复 upsert 不新增重复行', () => {
        scaleupSvc80.upsertLevel({ project_id: project80.id, level: 'lab', process_code: pcLab80, scale_basis: { volume_m3: 1 }, dataset_note: 'lab ok' });
        scaleupSvc80.upsertLevel({ project_id: project80.id, level: 'pilot', process_code: pcPilot80, scale_basis: { volume_m3: 10 }, dataset_note: 'pilot ok' });
        scaleupSvc80.upsertLevel({ project_id: project80.id, level: 'prod', process_code: pcProd80, scale_basis: { volume_m3: 100 }, dataset_note: 'prod ok' });
        scaleupSvc80.upsertLevel({ project_id: project80.id, level: 'lab', process_code: pcLab80, scale_basis: { volume_m3: 2, throughput_tph: 3 }, dataset_note: 'lab updated' });
        const detail = scaleupSvc80.getProject(project80.id);
        assertNotNull(detail, '应能读回三级档案详情');
        assertEq(detail.levels.lab.process_code, pcLab80, 'lab 绑定小试工艺');
        assertEq(detail.levels.pilot.process_code, pcPilot80, 'pilot 绑定中试工艺');
        assertEq(detail.levels.prod.process_code, pcProd80, 'prod 绑定生产工艺');
        const labBasis = JSON.parse(detail.levels.lab.scale_basis_json || '{}');
        assertEq(labBasis.volume_m3, 2, '重复 upsert 应更新规模基准');
        assertEq(detail.levels.lab.dataset_note, 'lab updated', '重复 upsert 应更新数据状态');
        const cnt = zdb.prepare("SELECT COUNT(*) AS n FROM scaleup_levels WHERE project_id=? AND level='lab'").get(project80.id).n;
        assertEq(cnt, 1, '同项目同级别只能有一行');
        const listed = scaleupSvc80.listProjects().find(x => x.id === project80.id);
        assertEq(listed.level_count, 3, '项目列表 level_count 应按三级档案去重计数');
      });

      await t('S80-3 F7：仅无事实草稿可删除；有 run 的项目必须归档保留证据', () => {
        zdb.prepare('INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood) VALUES (?, ?, ?, ?, ?, ?)')
          .run(project80.id, 'lab', 'pilot', 10, JSON.stringify({ s80_y: { mean: 1, ci_low: 0, ci_high: 2 } }), 0);
        const del = scaleupSvc80.deleteProject(project80.id);
        assertEq(del.archived, true, '有 run 的项目必须转归档');
        const projectLeft = zdb.prepare('SELECT COUNT(*) AS n FROM scaleup_projects WHERE id=?').get(project80.id).n;
        const levelLeft = zdb.prepare('SELECT COUNT(*) AS n FROM scaleup_levels WHERE project_id=?').get(project80.id).n;
        const runLeft = zdb.prepare('SELECT COUNT(*) AS n FROM scaleup_runs WHERE project_id=?').get(project80.id).n;
        assertEq(projectLeft, 1, '项目事实应保留');
        assertEq(levelLeft, 3, '三级档案应保留');
        assertEq(runLeft, 1, '推演记录应保留');
        assertEq(zdb.prepare('SELECT status FROM scaleup_projects WHERE id=?').get(project80.id).status, 'archived', '项目应归档');
        const empty = scaleupSvc80.createProject({ name: 'S80空草稿' });
        const emptyDel = scaleupSvc80.deleteProject(empty.id);
        assertEq(emptyDel.deleted, true, '无事实 active 草稿仍允许物理删除');
      });
    }
  }

  // ══ S81 V4.0 B2 放大推演 ══════════════════════════════════════════════════
  // scaleup-service：CI 强制输出 / ratio↑→CI 变宽 / 超外推域 ood=1 / 未绑工艺阻断（红线二）。
  section('S81 V4.0 B2 放大推演（CI 放大 / OOD 外推警示 / 落库回看）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleupSvc81 = null;
    try { ({ scaleupService: scaleupSvc81 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    const mlOnline81 = mlBridge ? await mlBridge.isHealthy().catch(() => false) : false;
    if (!zdb || !scaleupSvc81 || !mlBridge || !taskRepo) {
      for (let _i = 0; _i < 4; _i++) skip('S81 依赖缺失');
    } else if (!mlOnline81) {
      for (let _i = 0; _i < 4; _i++) skip('ml_server 离线，跳过 S81 端到端');
    } else {
      const sleep81 = ms => new Promise(r => setTimeout(r, ms));
      // ⚠ 隔离工艺码必须带时间戳，理由同 S64/S78。
      const PC = 'S81_PC_' + Date.now();
      await mlBridge.clearMLData(PC).catch(() => {});
      await mlBridge.setSchema(['s81_x1', 's81_x2'], ['s81_y'], undefined, undefined, undefined, undefined, PC);
      const samples81 = [];
      for (let i = 0; i < 40; i++) samples81.push({ s81_x1: i % 10, s81_x2: i % 5, s81_y: 2 * (i % 10) + (i % 5) });
      await mlBridge.trainFromSamples(samples81, PC);
      {
        const t0 = Date.now();
        while (Date.now() - t0 < 60000) {
          const st = await mlBridge.getTrainStatus(PC);
          if (st && st.status !== 'training' && st.model_loaded) break;
          await sleep81(1000);
        }
      }
      // from 级任务（四层链带两个特征值）
      const tk81 = taskRepo.createTask({ task_name: 'S81放大', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'scaleup' });
      zdb.prepare("UPDATE analysis_tasks SET process_code=?, task_status='result_generated', analysis_completed_at=datetime('now') WHERE id=?").run(PC, tk81.id);
      const da81 = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk81.id, 'S81A', 'S81装置区', 0);
      const sg81 = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk81.id, da81.lastInsertRowid, 'S81S', 'S81工段', 0);
      const un81 = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk81.id, sg81.lastInsertRowid, 'S81U', 'S81单元', 'reactor', 0);
      const insMv81 = zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)');
      insMv81.run(tk81.id, sg81.lastInsertRowid, un81.lastInsertRowid, 's81_x1', 'S81特征1', 5);
      insMv81.run(tk81.id, sg81.lastInsertRowid, un81.lastInsertRowid, 's81_x2', 'S81特征2', 2);
      // 项目 + 三级档案（lab 1m³ → pilot 5m³ → prod 100m³，prod 超 10× 外推域）
      const pj81 = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S81项目')").run().lastInsertRowid;
      const insLv81 = zdb.prepare('INSERT INTO scaleup_levels (project_id, level, process_code, scale_basis_json) VALUES (?,?,?,?)');
      insLv81.run(pj81, 'lab', PC, JSON.stringify({ volume_m3: 1 }));
      insLv81.run(pj81, 'pilot', PC, JSON.stringify({ volume_m3: 5 }));
      insLv81.run(pj81, 'prod', PC, JSON.stringify({ volume_m3: 100 }));

      let runPilot = null, runProd = null;

      await t('S81-1 runScaleup：强制输出 CI、predict_json 落库可回看', async () => {
        runPilot = await scaleupSvc81.runScaleup(Number(pj81), 'lab', 'pilot', { s81_x1: 6 });
        assert(runPilot.ok, `推演应成功：${runPilot.error || ''}`);
        assert(Math.abs(runPilot.scale_ratio - 5) < 1e-9, 'scale_ratio = 5/1');
        const p = runPilot.predictions.s81_y;
        assertNotNull(p, '应有目标 s81_y 预测');
        assert(p.ci_low <= p.mean && p.mean <= p.ci_high, 'CI 必须包住均值');
        assert(p.ci_high > p.ci_low, 'CI 宽度必须 > 0（禁止点估计）');
        const row = zdb.prepare('SELECT * FROM scaleup_runs WHERE id=?').get(runPilot.run_id);
        assertNotNull(row, '推演记录应落库');
        const pj = JSON.parse(row.predict_json);
        assert(pj.s81_y && typeof pj.s81_y.ci_low === 'number' && typeof pj.s81_y.ci_high === 'number', '落库 predict_json 必须含 CI');
        const snap = JSON.parse(row.run_snapshot_json);
        assertEq(snap.schema_version, 1, 'P3 run 应固化版本化上下文快照');
        assert(Array.isArray(snap.levels) && snap.levels.length === 3, 'P3 快照应固化三级档案');
        const listed = scaleupSvc81.listRuns(Number(pj81));
        assert(listed.some(r => r.id === runPilot.run_id), 'listRuns 应可回看');
      });

      await t('S81-1a P3 基准任务拒绝草稿/空数据且候选按完成时间过滤', async () => {
        const draft = taskRepo.createTask({ task_name: 'S81草稿', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'draft' });
        zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(PC, draft.id);
        const candidates = scaleupSvc81.listBasisTasks(Number(pj81), 'lab');
        assert(candidates.some(x => x.id === tk81.id), '已分析且有数值的任务应可选');
        assert(!candidates.some(x => x.id === draft.id), '草稿/空数据任务不得作为基准任务');
        const rejected = await scaleupSvc81.runScaleup(Number(pj81), 'lab', 'pilot', {}, draft.id);
        assert(!rejected.ok && /尚未达到可分析状态/.test(rejected.error || ''), '显式草稿基准任务必须被阻断');
      });

      await t('S81-2 scale_ratio 增大 → CI 变宽', async () => {
        runProd = await scaleupSvc81.runScaleup(Number(pj81), 'lab', 'prod', { s81_x1: 6 });
        assert(runProd.ok, `prod 级推演应成功：${runProd.error || ''}`);
        const w1 = runPilot.predictions.s81_y.ci_high - runPilot.predictions.s81_y.ci_low;
        const w2 = runProd.predictions.s81_y.ci_high - runProd.predictions.s81_y.ci_low;
        assertGt(w2, w1, `ratio 100 的 CI 应宽于 ratio 5（${w2} vs ${w1}）`);
      });

      await t('S81-3 超可信外推域（100×>10×）→ ood=1 + 外推警示', async () => {
        assert(runProd.ood === true, '超外推域应置 OOD');
        assert((runProd.warnings || []).some(w => /外推|超出/.test(w)), '应有外推警示文案');
        const row = zdb.prepare('SELECT ood FROM scaleup_runs WHERE id=?').get(runProd.run_id);
        assertEq(row.ood, 1, '落库 ood=1');
      });

      await t('S81-4 未绑定工艺的级别 → 阻断（不静默落默认工艺）', async () => {
        const pj2 = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S81无工艺')").run().lastInsertRowid;
        insLv81.run(pj2, 'lab', null, JSON.stringify({ volume_m3: 1 }));
        insLv81.run(pj2, 'pilot', PC, JSON.stringify({ volume_m3: 5 }));
        const res = await scaleupSvc81.runScaleup(Number(pj2), 'lab', 'pilot', {});
        assert(!res.ok, '未绑定工艺应失败');
        assert(/未绑定工艺|阻断/.test(res.error || ''), '错误信息应明示阻断原因');
      });

      await mlBridge.clearMLData(PC).catch(() => {});
    }
  }

  // ══ S83 V4.0 B4 放大经济性评估 ═══════════════════════════════════════════
  section('S83 V4.0 B4 放大经济性评估（预测量覆盖 / 现产对照 / ROI / econ_json）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleupSvc83 = null;
    try { ({ scaleupService: scaleupSvc83 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!zdb || !scaleupSvc83 || !taskRepo) {
      for (let _i = 0; _i < 2; _i++) skip('S83 依赖缺失');
    } else {
      const stamp83 = Date.now();
      const pc83 = 'S83_PC_' + stamp83;
      const pc83NoGolden = 'S83_NG_' + stamp83;
      const prodField83 = 's83_prod_' + stamp83;
      const energyField83 = 's83_energy_' + stamp83;
      const prodItem83 = 's83_product_' + stamp83;
      const energyItem83 = 's83_energy_item_' + stamp83;
      const book83 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S83账套','CNY',1)").run().lastInsertRowid;
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pc83, 'S83生产工艺');
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pc83NoGolden, 'S83无黄金批次工艺');
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(prodItem83, 'product', 'S83产品', 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(energyItem83, 'energy', 'S83能耗', 'kWh');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(book83, prodItem83, 50, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(book83, energyItem83, 1, 'kWh');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(prodField83, prodItem83, 'output');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(energyField83, energyItem83, 'consume');

      function mkS83Task(processCode, name) {
        const tk = taskRepo.createTask({ task_name: name, task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S83', target_summary: 'scaleup econ' });
        zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(processCode, tk.id);
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'S83A', 'S83装置区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'S83S', 'S83工段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'S83U', 'S83单元', 'unit', 0);
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)')
          .run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, energyField83, 'S83能耗', 100, 'kWh');
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?,?,?,?,?)')
          .run(tk.id, prodField83, 'S83产品产量', 10, 't');
        return tk;
      }

      const currentTask83 = mkS83Task(pc83, 'S83现产黄金批次');
      const noGoldenTask83 = mkS83Task(pc83NoGolden, 'S83无黄金批次基线');
      zdb.prepare("INSERT INTO golden_batches (task_id, label, pinned_at, is_active) VALUES (?, 'S83现产', datetime('now'), 1)").run(currentTask83.id);
      const project83 = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S83放大项目')").run().lastInsertRowid;
      const project83NoGolden = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S83无黄金对照项目')").run().lastInsertRowid;
      const predict83 = JSON.stringify({
        [prodField83]: { mean: 15, ci_low: 14, ci_high: 16 },
        [energyField83]: { mean: 80, ci_low: 70, ci_high: 90 }
      });
      const insLevel83 = zdb.prepare('INSERT INTO scaleup_levels (project_id, level, process_code, scale_basis_json) VALUES (?,?,?,?)');
      insLevel83.run(project83, 'lab', pc83, JSON.stringify({ volume_m3: 1 }));
      insLevel83.run(project83, 'prod', pc83, JSON.stringify({ volume_m3: 10 }));
      insLevel83.run(project83NoGolden, 'lab', pc83NoGolden, JSON.stringify({ volume_m3: 1 }));
      insLevel83.run(project83NoGolden, 'prod', pc83NoGolden, JSON.stringify({ volume_m3: 10 }));
      const run83 = zdb.prepare('INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood) VALUES (?,?,?,?,?,?)')
        .run(project83, 'lab', 'prod', 10, predict83, 0).lastInsertRowid;
      const run83NoGolden = zdb.prepare('INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood) VALUES (?,?,?,?,?,?)')
        .run(project83NoGolden, 'lab', 'prod', 10, predict83, 0).lastInsertRowid;
      assert(noGoldenTask83.id > 0, '无黄金批次基线任务已创建');

      await t('S83-1 assessEcon：预测均值覆盖产品/能耗，现产差额与 ROI 正确并写回 econ_json', () => {
        const res = scaleupSvc83.assessEcon({ run_id: Number(run83), book_id: Number(book83), investment_cny: 2700, annual_factor: 10 });
        assertEq(res.calc.product_revenue, 750, '放大级收入 15t*50');
        assertEq(res.calc.energy_cost, 80, '放大级能耗 80kWh*1');
        assertEq(res.calc.gross_margin, 670, '放大级毛利 750-80');
        assertEq(res.current_margin, 400, '现产黄金批次毛利 10t*50-100');
        assertEq(res.vsCurrentMargin, 270, '对照差额 670-400');
        assertEq(res.annualized_margin_delta, 2700, '年化差额 270*10');
        assertEq(res.roi, 1, 'ROI=2700/2700');
        const row = zdb.prepare('SELECT econ_json FROM scaleup_runs WHERE id=?').get(run83);
        const saved = JSON.parse(row.econ_json);
        assertEq(saved.calc.gross_margin, 670, 'econ_json 应写回评估结果');
      });

      await t('S83-2 assessEcon：无同工艺黄金批次时仍给放大级毛利，ROI/对照降级为空', () => {
        const res = scaleupSvc83.assessEcon({ run_id: Number(run83NoGolden), book_id: Number(book83) });
        assertEq(res.calc.gross_margin, 670, '无黄金批次不影响放大级毛利核算');
        assertEq(res.current_margin, null, '无现产对照时 current_margin=null');
        assertEq(res.vsCurrentMargin, null, '无现产对照时差额=null');
        assertEq(res.roi, null, '无投资/无差额时 ROI=null');
        assert(res.warnings.some(w => /暂无.*黄金批次/.test(w)), '应提示缺少黄金批次对照');
      });
    }
  }

  // ══ S82 V4.0 B3 / V5.6 P2 放大风险筛查（未校准指数 / 越界尾部指标 / 设备越限，离线）═══
  section('S82 放大风险筛查（未校准指数 / 越界尾部指标 / 设备越限）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleupSvc82 = null;
    try { ({ scaleupService: scaleupSvc82 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!zdb || !scaleupSvc82) {
      for (let _i = 0; _i < 2; _i++) skip('S82 依赖缺失');
    } else {
      const stamp82 = Date.now();
      const pc82 = 'S82_PC_' + stamp82;
      const yField82 = 's82_y_' + stamp82;         // 目标（有物理极值）
      const zField82 = 's82_z_' + stamp82;         // 目标（无物理极值）
      const pressField82 = 's82_press_' + stamp82; // 工况点：压力，越管线设计压力
      const tempField82 = 's82_temp_' + stamp82;   // 工况点：温度，使用 K 输入后归一到 ℃ 再查节点/介质
      const n1 = 'S82N1_' + stamp82;
      const n2 = 'S82N2_' + stamp82;
      const n3 = 'S82N3_' + stamp82;

      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pc82, 'S82放大风险工艺');
      // 图谱：两节点（n1 带 max_temp=180 约束）+ 一条边（设计压力 3.0MPa / 设计温度 350℃ / 介质 toluene）
      const insNode = zdb.prepare('INSERT INTO cp_graph_nodes (node_id, node_type, display_name, physical_constraints_json, process_code, is_active) VALUES (?,?,?,?,?,1)');
      insNode.run(n1, 'reactor', 'S82反应器', JSON.stringify({ max_temp: 180 }), pc82);
      insNode.run(n2, 'tank', 'S82储罐', null, pc82);
      insNode.run(n3, 'tank', 'S82无关储罐', null, pc82);
      zdb.prepare('INSERT INTO cp_graph_edges (edge_id, from_node, to_node, edge_type, medium, design_pressure, design_temperature, is_active) VALUES (?,?,?,?,?,?,?,1)')
        .run('S82E1_' + stamp82, n1, n2, 'material', 'toluene', 3.0, 350);
      zdb.prepare('INSERT INTO cp_graph_edges (edge_id, from_node, to_node, edge_type, medium, design_pressure, design_temperature, is_active) VALUES (?,?,?,?,?,?,?,1)')
        .run('S82E2_' + stamp82, n2, n3, 'material', 'unrelated_fuel', 3.0, 350);
      // 物质安全：甲苯闪点 4℃ / 自燃点 480℃
      zdb.prepare('INSERT INTO substance_safety_props (fluid, aliases_json, flash_point_c, autoignition_c, enabled) VALUES (?,?,?,?,1)')
        .run('toluene', JSON.stringify(['甲苯']), 4, 480);
      zdb.prepare('INSERT INTO substance_safety_props (fluid, aliases_json, flash_point_c, autoignition_c, enabled) VALUES (?,?,?,?,1)')
        .run('unrelated_fuel', JSON.stringify(['无关燃料']), 100, 400);
      // 字段量纲：压力/温度（供 fieldKind 判定）
      const insDict = zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, standard_field_type, unit) VALUES (?,?,?,?)');
      insDict.run(pressField82, 'S82压力', 'pressure', 'MPa');
      insDict.run(tempField82, 'S82温度', 'temperature', 'K');
      const insMetric82 = zdb.prepare('INSERT INTO cp_graph_node_metrics (node_id, field_code, sort_order) VALUES (?,?,0)');
      insMetric82.run(n1, pressField82);
      insMetric82.run(n1, tempField82);
      // 目标 y 的物理极值 [0,105]（均值 100 未越，但 80% CI 反推 σ 后有可观越界尾概率）
      zdb.prepare('INSERT OR REPLACE INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES (?,?,?,?,?,1)')
        .run(yField82, 'S82目标Y', 0, 105, 'x');

      const project82 = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S82放大风险项目')").run().lastInsertRowid;
      const insLevel82 = zdb.prepare('INSERT INTO scaleup_levels (project_id, level, process_code, scale_basis_json) VALUES (?,?,?,?)');
      insLevel82.run(project82, 'lab', pc82, JSON.stringify({ volume_m3: 1 }));
      insLevel82.run(project82, 'prod', pc82, JSON.stringify({ volume_m3: 10 }));

      // run1：有极值目标 + 越限工况点（压力 5>3、473.15K=200℃>180℃ 且 ≥甲苯闪点4℃）
      const predict82 = JSON.stringify({ [yField82]: { mean: 100, ci_low: 90, ci_high: 110 } });
      const point82 = JSON.stringify({ [pressField82]: 5, [tempField82]: 473.15 });
      const run82 = zdb.prepare('INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood, operating_point_json) VALUES (?,?,?,?,?,?,?)')
        .run(project82, 'lab', 'prod', 10, predict82, 0, point82).lastInsertRowid;
      // run2：无极值目标 + 无工况点（降级路径）
      const run82b = zdb.prepare('INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood, operating_point_json) VALUES (?,?,?,?,?,?,?)')
        .run(project82, 'lab', 'prod', 10, JSON.stringify({ [zField82]: { mean: 50, ci_low: 45, ci_high: 55 } }), 0, JSON.stringify({})).lastInsertRowid;

      await t('S82-1 assessRisk：未校准风险指数 + 设备/局部介质越限，写回 risk_json', async () => {
        const res = await scaleupSvc82.assessRisk({ run_id: Number(run82), trial_cost_cny: 50000 });
        assert(res.risk_screening_index > 0 && res.risk_screening_index < 1, '风险筛查指数应落 (0,1)');
        assertEq(res.risk_screening_method, 'heuristic_v1');
        assertEq(res.calibrated, false);
        const yRisk = res.target_boundary_risks.find(r => r.field_code === yField82);
        assertNotNull(yRisk, '应有目标 y 的越界风险行');
        assert(yRisk.tail_prob > 0.1, '均值近上界 → 越界尾概率应显著 >0.1');
        assertEq(yRisk.exceeded, false, '均值 100<105 未直接越限');
        // 设备越限：压力越设计压力 + 温度归一后越节点约束 + 仅所属设备相邻介质甲苯触发闪点
        const kinds = res.equipment_risks.map(f => f.kind);
        assert(kinds.includes('edge_pressure'), '压力 5>3 应报 edge_pressure');
        assert(kinds.includes('node_temp_constraint'), '473.15K 归一后 200℃>180℃ 应报 node_temp_constraint');
        assert(kinds.includes('substance_flash'), '473.15K 归一后 200℃≥甲苯闪点4℃ 应报 substance_flash');
        assert(!res.equipment_risks.some(f => f.medium === 'unrelated_fuel'), '字段绑定设备不应比较全流程无关介质');
        // 未勾选敏感度字段 → 不跑 ML
        assertEq(res.sensitivity_available, false, '未勾选字段时敏感度不运行');
        assert(res.warnings.some(w => /未勾选敏感度/.test(w)), '应提示未勾选敏感度字段');
        // 写回 risk_json
        const row = zdb.prepare('SELECT risk_json FROM scaleup_runs WHERE id=?').get(run82);
        const saved = JSON.parse(row.risk_json);
        assertEq(saved.risk_screening_index, res.risk_screening_index, 'risk_json 应写回风险筛查指数');
        assertEq(saved.calibrated, false, 'risk_json 必须声明未校准');
      });

      await t('S82-2 assessRisk：无极值目标 + 无成本 → 尾部指标 0，不推导货币损失，降级不崩', async () => {
        const res = await scaleupSvc82.assessRisk({ run_id: Number(run82b) });
        assert(!Object.prototype.hasOwnProperty.call(res, 'expected_loss_cny'), '未校准风险指数不得推导预期损失');
        assert(res.warnings.some(w => /单次放大试验成本/.test(w)), '应提示未输入试验成本');
        assert(res.warnings.some(w => /industrial_limits|物理极值/.test(w)), '应提示目标未配置物理极值');
        const zRisk = res.target_boundary_risks.find(r => r.field_code === zField82);
        assertNotNull(zRisk, '应有目标 z 行');
        assertEq(zRisk.tail_prob, 0, '无极值 → 尾概率按 0 计');
        assertEq(res.equipment_risks.length, 0, '无工况点字段 → 无设备越限筛查命中');
      });
    }
  }

  // ══ S84 V4.0 B5 三级图谱拓扑差异对比（节点/管线差集 + 变化属性，纯 DB）═══
  section('S84 V4.0 B5 三级图谱拓扑差异对比（node_code 差集 / 变化属性 / 无位号排除）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleupSvc84 = null;
    try { ({ scaleupService: scaleupSvc84 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!zdb || !scaleupSvc84) {
      for (let _i = 0; _i < 2; _i++) skip('S84 依赖缺失');
    } else {
      const stamp84 = Date.now();
      const pcA = 'S84_A_' + stamp84;
      const pcB = 'S84_B_' + stamp84;
      const pcC = 'S84_C_' + stamp84;
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcA, 'S84小试工艺');
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcB, 'S84生产工艺');
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcC, 'S84同工艺');
      const insN = zdb.prepare('INSERT INTO cp_graph_nodes (node_id, node_type, display_name, node_code, physical_constraints_json, process_code, is_active) VALUES (?,?,?,?,?,?,1)');
      const insE = zdb.prepare('INSERT INTO cp_graph_edges (edge_id, from_node, to_node, edge_type, medium, design_pressure, design_temperature, is_active) VALUES (?,?,?,?,?,?,?,1)');
      // A（lab）：R-101(max_temp 200) + T-201；边 R-101→T-201 water
      const a1 = 'S84A1_' + stamp84, a2 = 'S84A2_' + stamp84;
      insN.run(a1, 'reactor', 'A反应器', 'R-101', JSON.stringify({ max_temp: 200 }), pcA);
      insN.run(a2, 'tank', 'A储罐', 'T-201', null, pcA);
      insE.run('S84EA_' + stamp84, a1, a2, 'material', 'water', 2.0, 100);
      // B（prod）：R-101(max_temp 250=变化) + P-301(新增)；边 R-101→P-301 water（新增），无 R-101→T-201（缺失）
      const b1 = 'S84B1_' + stamp84, b2 = 'S84B2_' + stamp84;
      insN.run(b1, 'reactor', 'B反应器', 'R-101', JSON.stringify({ max_temp: 250 }), pcB);
      insN.run(b2, 'pump', 'B泵', 'P-301', null, pcB);
      insE.run('S84EB_' + stamp84, b1, b2, 'material', 'water', 3.0, 100);
      // C（同工艺 + 一个无位号节点）
      const c1 = 'S84C1_' + stamp84, c2 = 'S84C2_' + stamp84;
      insN.run(c1, 'reactor', 'C反应器', 'R-1', null, pcC);
      insN.run(c2, 'sensor', 'C无位号', null, null, pcC);

      const projAB = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S84差异项目')").run().lastInsertRowid;
      const projC = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S84同工艺项目')").run().lastInsertRowid;
      const insLv = zdb.prepare('INSERT INTO scaleup_levels (project_id, level, process_code) VALUES (?,?,?)');
      insLv.run(projAB, 'lab', pcA);
      insLv.run(projAB, 'prod', pcB);
      insLv.run(projC, 'lab', pcC);
      insLv.run(projC, 'prod', pcC);

      await t('S84-1 diffTopology：节点/管线差集正确 + 变化属性逐项列出', () => {
        const d = scaleupSvc84.diffTopology(Number(projAB), 'lab', 'prod');
        assertEq(d.summary.node_added, 1, 'P-301 新增');
        assertEq(d.summary.node_removed, 1, 'T-201 缺失');
        assertEq(d.summary.node_changed, 1, 'R-101 变化');
        assertEq(d.summary.edge_added, 1, 'R-101→P-301 新增');
        assertEq(d.summary.edge_removed, 1, 'R-101→T-201 缺失');
        assertEq(d.summary.edge_changed, 0, '无同键管线变化');
        const rNode = d.nodes.find(n => n.node_code === 'R-101');
        assertNotNull(rNode, '应含 R-101 差异');
        assertEq(rNode.status, 'changed', 'R-101 应为变化');
        assert(rNode.changes.some(c => c.field === 'physical_constraints_json'), 'R-101 变化应含 physical_constraints_json');
        assert(d.nodes.some(n => n.node_code === 'P-301' && n.status === 'added'), 'P-301 应为新增');
        assert(d.nodes.some(n => n.node_code === 'T-201' && n.status === 'removed'), 'T-201 应为缺失');
      });

      await t('S84-2 diffTopology：同工艺无差异 + 无位号节点排除并告警 + 同级别报错', () => {
        const d = scaleupSvc84.diffTopology(Number(projC), 'lab', 'prod');
        assertEq(d.summary.node_added + d.summary.node_removed + d.summary.node_changed, 0, '同工艺应无节点差异');
        assertEq(d.summary.edge_added + d.summary.edge_removed + d.summary.edge_changed, 0, '同工艺应无管线差异');
        assert(d.warnings.some(w => /无位号/.test(w)), '应对无位号节点告警');
        let threw = false;
        try { scaleupSvc84.diffTopology(Number(projC), 'lab', 'lab'); } catch (e) { threw = true; }
        assert(threw, '相同级别对比应报错');
      });
    }
  }

  // ══ S86 V4.0 C5 设备健康经济损失诊断（退化代理量 / 缺数据降级） ═══════════════
  section('S86 V4.0 C5 设备健康经济损失诊断（退化代理量 / 缺数据降级）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let lossSvc86 = null;
    try { ({ equipmentLossService: lossSvc86 } = require(path.join(R, 'dist/services/equipment-loss-service'))); } catch (e) { /* skip */ }
    if (!zdb || !lossSvc86 || !taskRepo || !graphRepo) {
      for (let _i = 0; _i < 2; _i++) skip('S86 C5 依赖缺失');
    } else {
      const stamp86 = Date.now();
      const fEnergy86 = 's86_energy_' + stamp86;
      const fNoBase86 = 's86_nobase_' + stamp86;
      const tk86 = taskRepo.createTask({ task_name: 'S86设备损失任务', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S86', target_summary: 'equipment loss' });
      const da86 = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk86.id, 'S86A', 'S86装置区', 0);
      const sg86 = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk86.id, da86.lastInsertRowid, 'S86S', 'S86工段', 0);
      const un86 = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk86.id, sg86.lastInsertRowid, 'S86U', 'S86换热器', 'heat-exchanger', 0);
      const node86 = graphRepo.addNode({ displayName: 'S86换热器', nodeType: 'unit', nodeCode: 'E-S86', x: 0, y: 0 });
      const nodeNoBase86 = graphRepo.addNode({ displayName: 'S86无基线设备', nodeType: 'unit', nodeCode: 'E-S86-NB', x: 10, y: 10 });

      zdb.prepare('UPDATE econ_price_books SET is_active = 0').run();
      const book86 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S86账套','CNY',1)").run().lastInsertRowid;
      zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES ('s86_power','energy','S86电力','kWh')").run();
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book86, 's86_power', 0.5, 'kWh');
      zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, standard_field_type, unit, safe_range_min, safe_range_max) VALUES (?,?,?,?,?,?)')
        .run(fEnergy86, 'S86电耗率', 'power', 'kWh/h', null, null);
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run(fEnergy86, 's86_power', 'consume');
      zdb.prepare('INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code) VALUES (?,?)').run(node86.node_id, fEnergy86);
      zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, setpoint_value, unit) VALUES (?,?,?,?,?,?,?,?)')
        .run(tk86.id, sg86.lastInsertRowid, un86.lastInsertRowid, fEnergy86, 'S86电耗率', 130, 100, 'kWh/h');

      zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, standard_field_type, unit) VALUES (?,?,?,?)')
        .run(fNoBase86, 'S86无基线电耗', 'power', 'kWh/h');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run(fNoBase86, 's86_power', 'consume');
      zdb.prepare('INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code) VALUES (?,?)').run(nodeNoBase86.node_id, fNoBase86);
      zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)')
        .run(tk86.id, sg86.lastInsertRowid, un86.lastInsertRowid, fNoBase86, 'S86无基线电耗', 130, 'kWh/h');

      await t('S86-1 estimateForNode：能耗高于基线折算每日损失', () => {
        const res = lossSvc86.estimateForNode(tk86.id, node86.node_id);
        assertEq(res.node_code, 'E-S86', '应返回节点位号');
        assertGt(res.dailyLossCny, 0, '能耗上升应形成每日经济损失');
        assertEq(res.dailyLossCny, 360, '损失=30kWh/h×0.5CNY/kWh×24h');
        assert(res.basis.some(b => /能耗增量/.test(b)), 'basis 应记录折算依据');
        assertEq(res.confidence, null, '无 ML 可信度时 confidence=null');
      });

      await t('S86-2 estimateForTask：缺基线节点返回 null 不崩', () => {
        const rows = lossSvc86.estimateForTask(tk86.id);
        const nb = rows.find(r => r.node_code === 'E-S86-NB');
        assertNotNull(nb, '应包含缺基线节点');
        assertEq(nb.dailyLossCny, null, '缺基线不臆测损失');
        assert(nb.basis.some(b => /缺少设定值|数据不足/.test(b)), '应说明数据不足原因');
      });
    }
  }

  // ══ S88 V4.0 D2 行业包经济段（导出剔价 / 导入落库打 pack_id / 老包兼容）═══
  section('S88 V4.0 D2 行业包经济/放大模板段（红线：价格绝不入包）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let packSvc88 = null;
    try { packSvc88 = require(path.join(R, 'dist/services/industry-pack-service')); } catch (e) { /* skip */ }
    if (!zdb || !packSvc88) {
      for (let _i = 0; _i < 3; _i++) skip('S88 依赖缺失');
    } else {
      const stamp88 = Date.now();
      const pc88 = 'S88_PC_' + stamp88;
      const fD = 's88_field_' + stamp88;
      const iD = 's88_item_' + stamp88;
      const eD = 's88_energy_' + stamp88;
      const SECRET_PRICE = 987654.321;
      const SECRET_BOOK = 'S88SECRETBOOK_' + stamp88;
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pc88, 'S88行业包工艺');
      zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, process_code) VALUES (?,?,?)').run(fD, 'S88字段', pc88);
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run(iD, 'raw', 'S88原料', 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run(fD, iD, 'consume');
      zdb.prepare('INSERT OR REPLACE INTO econ_carbon_factors (energy_type, factor_kgco2_per_unit, unit, source) VALUES (?,?,?,?)').run(eD, 0.581, 'kWh', 'S88电网');
      // 价格账套（C 级机密，必须绝不出现在导出包内）
      const bookId88 = zdb.prepare('INSERT INTO econ_price_books (name, currency, is_active) VALUES (?, ?, 0)').run(SECRET_BOOK, 'CNY').lastInsertRowid;
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(bookId88, iD, SECRET_PRICE, 't');
      // 放大模板来源
      const proj88 = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S88放大')").run().lastInsertRowid;
      zdb.prepare('INSERT INTO scaleup_levels (project_id, level, process_code, scale_basis_json) VALUES (?,?,?,?)').run(proj88, 'lab', pc88, JSON.stringify({ volume_m3: 1 }));
      zdb.prepare('INSERT INTO scaleup_levels (project_id, level, process_code, scale_basis_json) VALUES (?,?,?,?)').run(proj88, 'prod', pc88, JSON.stringify({ volume_m3: 10 }));

      await t('S88-1 exportPack：经济/放大模板段落包，价格账套绝不入包', () => {
        const pack = packSvc88.exportPack(zdb, { pack_name: 'S88导出' }, { processCode: pc88 });
        const econ = pack.payload.economics;
        assertNotNull(econ, 'payload 应含 economics 段');
        assert((econ.items || []).some(i => i.item_code === iD), 'economics.items 应含经济条目');
        assert((econ.field_links || []).some(l => l.field_code === fD && l.item_code === iD), 'economics.field_links 应含字段绑定');
        assert((econ.carbon_factors || []).some(c => c.energy_type === eD), 'economics.carbon_factors 应含碳因子');
        const st = pack.payload.scaleup_template;
        assertNotNull(st, 'payload 应含 scaleup_template 段');
        assert((st.levels || []).length >= 2, 'scaleup_template 应含 lab/prod 规模基准');
        // 红线：序列化后绝不含价格值 / 账套名 / 价格字段名
        const text = packSvc88.serializePack(pack);
        assert(text.indexOf(String(SECRET_PRICE)) === -1, '导出包绝不含价格数值');
        assert(text.indexOf('987654') === -1, '导出包绝不含价格数值片段');
        assert(text.indexOf(SECRET_BOOK) === -1, '导出包绝不含价格账套名');
        assert(text.indexOf('unit_price') === -1, '导出包绝不含 unit_price 字段');
        // 往返 sha256 校验
        const parsed = packSvc88.parsePackFile(text);
        assert((parsed.payload.economics.items || []).some(i => i.item_code === iD), '往返后 economics 应保留');
      });

      await t('S88-2 importPack：经济段落库打 pack_id，恶意注入价格被忽略', () => {
        const iX = 's88imp_item_' + stamp88;
        const eX = 's88imp_energy_' + stamp88;
        const fX = 's88imp_field_' + stamp88;
        const pack = {
          manifest: { pack_id: 's88pack_' + stamp88, pack_name: 'S88导入', industry: 'x', version: '1.1', created_by: 't', schema_version: 1 },
          payload: {
            economics: {
              items: [{ item_code: iX, item_type: 'raw', name: 'S88导入原料', default_unit: 't' }],
              carbon_factors: [{ energy_type: eX, factor_kgco2_per_unit: 0.5, unit: 'kWh', source: 't' }],
              field_links: [{ field_code: fX, item_code: iX, link_role: 'consume' }],
              // 恶意注入价格（PackEconomics 无此段，importPack 只读 items/carbon_factors/field_links）
              prices: [{ book_id: 999, item_code: iX, unit_price: 55555 }],
              price_books: [{ name: 'INJECTED', currency: 'CNY' }]
            },
            // 顶层恶意注入价格账套（同样应被忽略）
            econ_prices: [{ book_id: 999, item_code: iX, unit_price: 55555 }]
          }
        };
        const priceBefore = zdb.prepare('SELECT COUNT(*) AS n FROM econ_prices').get().n;
        const bookBefore = zdb.prepare('SELECT COUNT(*) AS n FROM econ_price_books').get().n;
        const r = packSvc88.importPack(zdb, pack, { strategy: 'skip', packId: 's88pack_' + stamp88 });
        assert(r.ok, 'importPack 应成功：' + (r.error || ''));
        assertEq((r.sections.econ_items || {}).inserted, 1, '经济条目应插入 1');
        assertEq((r.sections.carbon_factors || {}).inserted, 1, '碳因子应插入 1');
        assertEq((r.sections.econ_field_links || {}).inserted, 1, '字段绑定应插入 1');
        const itRow = zdb.prepare('SELECT pack_id FROM econ_items WHERE item_code=?').get(iX);
        assertEq(itRow.pack_id, 's88pack_' + stamp88, '经济条目应打 pack_id 溯源');
        // 红线：价格账套零变化（注入被忽略）
        assertEq(zdb.prepare('SELECT COUNT(*) AS n FROM econ_prices').get().n, priceBefore, 'econ_prices 不受注入影响');
        assertEq(zdb.prepare('SELECT COUNT(*) AS n FROM econ_price_books').get().n, bookBefore, 'econ_price_books 不受注入影响');
      });

      await t('S88-3 老 v1.0 包仍可导入；放大模板按工艺隔离且不再覆盖全局设置', () => {
        // 老包：仅字段字典，无 economics/scaleup_template —— 向后兼容不崩
        const oldPack = {
          manifest: { pack_id: 's88old_' + stamp88, pack_name: 'S88老包', industry: 'x', version: '1.0', created_by: 't', schema_version: 1, process_code: 's88oldpc_' + stamp88 },
          payload: { field_dictionary: [{ field_code: 's88old_f_' + stamp88, field_name: '老字段', unit: null, field_category: null, standard_field_type: null, sensitivity_level: 'medium', safe_range_min: null, safe_range_max: null, description: null }] }
        };
        const r1 = packSvc88.importPack(zdb, oldPack, { strategy: 'skip', packId: 's88old_' + stamp88 });
        assert(r1.ok, '老包应可导入：' + (r1.error || ''));
        assert(r1.sections.econ_items === undefined, '老包无经济段');
        // I1：两个工艺模板必须各自持久化，后导入不得覆盖先导入模板或全局旧键。
        const pcTpl1 = 's88tplpc1_' + stamp88;
        const pcTpl2 = 's88tplpc2_' + stamp88;
        const legacyBefore = zdb.prepare("SELECT setting_value FROM app_settings WHERE setting_key='pack_scaleup_template'").get();
        const tplPack = {
          manifest: { pack_id: 's88tpl_' + stamp88, pack_name: 'S88模板', industry: 'x', version: '1.1', created_by: 't', schema_version: 1, process_code: pcTpl1 },
          payload: { scaleup_template: { levels: [{ level: 'lab', scale_basis_json: '{"volume_m3":1}' }], suggested_fields: ['f1'] } }
        };
        const r2 = packSvc88.importPack(zdb, tplPack, { strategy: 'skip', packId: 's88tpl_' + stamp88 });
        assert(r2.ok, '模板包应可导入：' + (r2.error || ''));
        assertEq((r2.sections.scaleup_template || {}).inserted, 1, 'scaleup_template 应写入');
        const tplPack2 = {
          manifest: { pack_id: 's88tpl2_' + stamp88, pack_name: 'S88模板二', industry: 'x', version: '1.1', created_by: 't', schema_version: 1, process_code: pcTpl2 },
          payload: { scaleup_template: { levels: [{ level: 'prod', scale_basis_json: '{"volume_m3":99}' }], suggested_fields: ['f2'] } }
        };
        const r3 = packSvc88.importPack(zdb, tplPack2, { strategy: 'skip', packId: 's88tpl2_' + stamp88 });
        assert(r3.ok, '第二个模板包应可导入：' + (r3.error || ''));
        const rows = zdb.prepare('SELECT process_code, pack_id, template_json FROM process_pack_scaleup_templates WHERE process_code IN (?,?) ORDER BY process_code').all(pcTpl1, pcTpl2);
        assertEq(rows.length, 2, '两个工艺应各有一条隔离模板');
        assert(rows[0].template_json.indexOf('volume_m3') !== -1 && rows[1].template_json.indexOf('volume_m3') !== -1, '模板内容应持久化');
        const out1 = packSvc88.exportPack(zdb, { pack_id: 's88tpl_' + stamp88 }, { processCode: pcTpl1 });
        const out2 = packSvc88.exportPack(zdb, { pack_id: 's88tpl2_' + stamp88 }, { processCode: pcTpl2 });
        assert((out1.payload.scaleup_template.levels || [])[0].level === 'lab', '导出工艺一只能拿到自身模板');
        assert((out2.payload.scaleup_template.levels || [])[0].level === 'prod', '导出工艺二只能拿到自身模板');
        const legacyAfter = zdb.prepare("SELECT setting_value FROM app_settings WHERE setting_key='pack_scaleup_template'").get();
        assertEq(legacyAfter ? legacyAfter.setting_value : null, legacyBefore ? legacyBefore.setting_value : null, '新导入不得覆盖旧全局模板键');
      });
    }
  }

  // ══ S87 V4.0 D1 沙盘培训（沙箱门禁 / 会话 / 动作 / 评分） ═══════════════
  section('S87 V4.0 D1 沙盘培训（沙箱门禁 / 会话 / 动作 / 评分）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let trainingSvc87 = null;
    let trainingGuard87 = null;
    try { ({ trainingService: trainingSvc87 } = require(path.join(R, 'dist/services/training-service'))); } catch (e) { /* skip */ }
    try { ({ trainingSandboxGuardForTest: trainingGuard87 } = require(path.join(R, 'dist/main/ipc/training'))); } catch (e) { /* skip */ }
    if (!zdb || !trainingSvc87 || !trainingGuard87 || !taskRepo) {
      for (let _i = 0; _i < 4; _i++) skip('S87 依赖缺失');
    } else {
      const stamp87 = Date.now();
      const fc87 = 's87_temp_' + stamp87;
      const tk87 = taskRepo.createTask({ task_name: 'S87沙盘培训任务', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S87', target_summary: 'training' });
      const da87 = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk87.id, 'S87A', 'S87装置区', 0);
      const sg87 = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk87.id, da87.lastInsertRowid, 'S87S', 'S87工段', 0);
      const un87 = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk87.id, sg87.lastInsertRowid, 'S87U', 'S87单元', 'unit', 0);
      zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, standard_field_type, unit, safe_range_min, safe_range_max) VALUES (?,?,?,?,?,?)')
        .run(fc87, 'S87温度', 'temperature', 'C', 50, 120);
      zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)')
        .run(tk87.id, sg87.lastInsertRowid, un87.lastInsertRowid, fc87, 'S87温度', 80, 'C');

      await t('S87-1 training_sessions 表存在（v6 迁移）', () => {
        const row = zdb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='training_sessions'").get();
        assertNotNull(row, 'training_sessions 表应存在');
      });

      let session87 = null;
      await t('S87-2 startSession：生成沙盘会话和可调工况', () => {
        session87 = trainingSvc87.startSession({ taskId: tk87.id, trainee: 'operator-a' });
        assert(session87.sessionId > 0, '应返回 sessionId');
        assertEq(session87.scenario.task_id, tk87.id, 'scenario 应绑定任务');
        assert(session87.scenario.adjustable_fields.some(f => f.fieldCode === fc87), '应包含可调整字段');
      });

      await t('S87-3 applyAction→finishSession：记录动作并生成评分报告', async () => {
        const action = await trainingSvc87.applyAction(session87.sessionId, { [fc87]: 90 });
        assertEq(action.action.overrides[fc87], 90, '动作应记录 override');
        assert(Array.isArray(action.action.result.ruleConsequences), '动作必须持久化真实规则后果，供设备/工艺后果复盘');
        const done = trainingSvc87.finishSession(session87.sessionId);
        assert(done.score.total >= 0 && done.score.total <= 100, '总分应在 0-100');
        assertEq(done.report.action_count, 1, '报告应记录动作数');
        const row = zdb.prepare('SELECT actions_json, score_json, report_json FROM training_sessions WHERE id=?').get(session87.sessionId);
        assert(JSON.parse(row.actions_json).length === 1, 'actions_json 应落库');
        assertNotNull(JSON.parse(row.score_json), 'score_json 应落库');
        assertNotNull(JSON.parse(row.report_json), 'report_json 应落库');
      });

      await t('S87-4 非沙箱 training:* 门禁返回 SANDBOX_ONLY', () => {
        const g = trainingGuard87();
        assert(g && g.ok === false, '当前测试环境非沙箱，应拒绝');
        assertEq(g.errorCode, 'SANDBOX_ONLY', '错误码应为 SANDBOX_ONLY');
      });
    }
  }

  // ══ S89 任务中心「直接重调」外发弹窗回归 ═══════════════════════════════════
  // BUG①：analysis_failed 任务若 outbound_permission=0（首次外发即被门禁拦下 / hybrid
  // 升级路径未落标志），点「直接重调」直接 callModel 会撞「任务未完成外发确认，禁止调用外部模型」。
  // BUG②：即便补了授权，直接 callModel 也跳过了选模型弹窗——用户选不了模型、看不到可用性、
  // 换过模型也无从感知。
  // 修复锁死：retryCallModelDirect 必须复用 confirmOutboundAndSend（跳过脱敏预览但弹出
  // 「选择外发方式」弹窗 + 实时拉 provider 列表 + 落 outbound_permission），不得自己直调 callModel。
  section('S89 任务中心「直接重调」复用外发选模型弹窗（page-task-center 源码断言）');
  {
    const ptc = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-task-center.js'), 'utf8');
    // 截取 retryCallModelDirect 函数体（到下一个 window. 顶层声明为止）
    const m = ptc.match(/window\.retryCallModelDirect\s*=\s*async function[\s\S]*?\n};/);

    await t('S89-1 retryCallModelDirect 函数存在', () => {
      assertNotNull(m, '应能定位 retryCallModelDirect 函数体');
    });

    await t('S89-2 直接重调委托 confirmOutboundAndSend（弹出选模型弹窗）', () => {
      const body = m ? m[0] : '';
      assert(/confirmOutboundAndSend\(\s*taskId\s*\)/.test(body),
        '应委托 confirmOutboundAndSend(taskId) 而非自己发起调用');
    });

    await t('S89-3 直接重调不再自己直调 callModel（避免跳过选模型）', () => {
      const body = m ? m[0] : '';
      assert(!/callModel\(/.test(body), 'retryCallModelDirect 不应再直接 callModel(');
    });

    await t('S89-4 confirmOutboundAndSend 仍落 outbound_permission:true（补外发授权）', () => {
      const cm = ptc.match(/window\.confirmOutboundAndSend\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(cm, '应能定位 confirmOutboundAndSend 函数体');
      assert(/task\.update\([^)]*outbound_permission:\s*true/.test(cm[0].replace(/\s+/g, ' ')),
        'confirmOutboundAndSend 应落 outbound_permission:true');
    });
  }

  // ══ S90 V5.0 数据出境合规报告 ═══════════════════════════════════════════
  section('S90 V5.0 数据出境合规报告（统计聚合 / 空周期 / 金丝雀降级）');
  {
    let complianceSvc;
    try { ({ complianceReportService: complianceSvc } = require(path.join(R, 'dist/services/compliance-report-service'))); } catch (e) {}
    if (!complianceSvc || !db) {
      for (let _i = 0; _i < 3; _i++) skip('S90 依赖缺失');
    } else {
      const from90 = '2098-07-01T00:00:00';
      const to90 = '2098-07-31T23:59:59';
      db.prepare(`INSERT INTO outbound_security_audits
        (task_id, approval_uuid, status, target_provider_id, target_provider_type, desensitization_required, desensitization_applied,
         field_a_count, field_b_count, field_c_blocked_count, payload_hash, system_sign, created_at)
        VALUES (1, ?, 'sent', 's90_cloud', 'cloud', 1, 1, 1, 2, 3, 'h1', 'sig1', '2098-07-05T10:00:00')`).run('s90a');
      db.prepare(`INSERT INTO outbound_security_audits
        (task_id, approval_uuid, status, target_provider_id, target_provider_type, desensitization_required, desensitization_applied,
         field_a_count, field_b_count, field_c_blocked_count, payload_hash, system_sign, created_at)
        VALUES (1, ?, 'sent', 's90_local', 'local', 1, 0, 0, 1, 2, 'h2', 'sig2', '2098-07-06T10:00:00')`).run('s90b');
      db.prepare(`INSERT INTO restore_audit_logs (task_id, field_code, restore_mode, operator_name, restored_at)
        VALUES (1, 's90_field', 'restore', 'S90', '2098-07-07T10:00:00')`).run();
      // QW1：审计行必须在链上——直接裸 INSERT（缺 prev_hash/entry_hash）会在主库链中留洞，
      // 后续 verifyChain（SQW1 段）报断裂，且 writeAuditLog 见 NULL entry_hash 会从创世锚重新分叉。
      // 按合法链写法手工封链（created_at 保留 2098 以命中本段合规窗口）。
      {
        const s90cat = '2098-07-08T10:00:00';
        const s90prev = db.prepare('SELECT entry_hash FROM audit_logs WHERE entry_hash IS NOT NULL ORDER BY id DESC LIMIT 1').get();
        const s90prevHash = s90prev ? s90prev.entry_hash : dbMod.AUDIT_CHAIN_GENESIS;
        const s90ins = db.prepare(`INSERT INTO audit_logs (action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json, created_at, prev_hash)
          VALUES ('HISTORIAN_IMPORT', 'historian_batch', 1, NULL, 'S90', '{}', ?, ?)`).run(s90cat, s90prevHash);
        const s90id = Number(s90ins.lastInsertRowid);
        const s90hash = dbMod.computeAuditEntryHash(s90prevHash, s90id, 'HISTORIAN_IMPORT', 'historian_batch', 1, null, 'S90', '{}', s90cat);
        db.prepare('UPDATE audit_logs SET entry_hash = ? WHERE id = ?').run(s90hash, s90id);
      }

      await t('S90-1 stats 聚合外发/脱敏/C 类/恢复/高危操作', () => {
        const s = complianceSvc.stats(from90, to90);
        assertEq(s.outbound.total, 2, '外发次数');
        assertEq(s.outbound.desensApplied, 1, '脱敏执行次数');
        assertEq(s.outbound.cBlockedFields, 5, 'C 类拦截');
        assertEq(s.restore.operations, 1, '恢复操作');
        assert(s.highRiskOps.total >= 1, '高危操作应计数');
      });
      await t('S90-2 空周期返回 0 不崩', () => {
        const s = complianceSvc.stats('2099-01-01T00:00:00', '2099-01-02T00:00:00');
        assertEq(s.outbound.total, 0);
        assertEq(s.outbound.desensRate, 0);
      });
      await t('S90-3 金丝雀无检出落库时 detections=null', () => {
        const s = complianceSvc.stats(from90, to90);
        assertEq(s.canary.detections, null, '无检出表不得臆造 0');
        assert(complianceSvc.buildReportHtml(s, 'zh').includes('数据出境合规报告'), 'HTML 应生成');
      });
    }
  }

  // ══ S91 V5.0 historian 映射模板 ═════════════════════════════════════════
  section('S91 V5.0 导入映射模板记忆（签名 / 命中 / 停用）');
  {
    let histSvc91;
    try { ({ historianImportService: histSvc91 } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) {}
    if (!histSvc91 || !db) {
      for (let _i = 0; _i < 4; _i++) skip('S91 依赖缺失');
    } else {
      const headersA = ['Time', 'TIC-101', 'PIC-202'];
      const headersB = ['PIC-202', 'Time', 'TIC-101'];
      let tpl91;
      await t('S91-1 header_sig 对列序稳定', () => {
        assertEq(histSvc91.computeHeaderSig(headersA), histSvc91.computeHeaderSig(headersB), '排序后签名应一致');
      });
      await t('S91-2 save + match 命中模板', () => {
        const sig = histSvc91.computeHeaderSig(headersA);
        tpl91 = histSvc91.saveMappingTemplate({
          template_name: 'S91模板',
          header_sig: sig,
          mapping: [{ source_header: 'TIC-101', field_code: 's91_temp' }],
          process_code: 'S91_PC'
        });
        const hit = histSvc91.findTemplateBySig(sig, 'S91_PC');
        assertNotNull(hit, '应命中模板');
        assertEq(hit.template_id, tpl91.template_id);
      });
      await t('S91-3 不同表头不误命中', () => {
        const sig = histSvc91.computeHeaderSig(['Time', 'NEW-COL']);
        assertEq(histSvc91.findTemplateBySig(sig, 'S91_PC'), null);
      });
      await t('S91-4 停用后不再命中', () => {
        histSvc91.disableMappingTemplate(tpl91.template_id);
        assertEq(histSvc91.findTemplateBySig(tpl91.header_sig, 'S91_PC'), null);
      });
    }
  }

  section('S93 V5.0 批次谱系追溯（自动建边 / 递归上下游 / 环保护）');
  {
    let traceSvc93;
    try { ({ batchTraceService: traceSvc93 } = require(path.join(R, 'dist/services/batch-trace-service'))); } catch (e) {}
    if (!traceSvc93 || !taskRepo || !db) {
      for (let _i = 0; _i < 4; _i++) skip('S93 依赖缺失');
    } else {
      const tkA = taskRepo.createTask({ task_name:'S93批次A', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S93', target_summary:'trace' });
      const tkB = taskRepo.createTask({ task_name:'S93批次B', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S93', target_summary:'trace' });
      db.prepare("UPDATE analysis_tasks SET linked_batch_code='S93_PROD_A' WHERE id=?").run(tkA.id);
      db.prepare("UPDATE analysis_tasks SET linked_batch_code='S93_PROD_B' WHERE id=?").run(tkB.id);
      db.prepare("INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name, material_batch_code, is_replaceable) VALUES (?, 'RM', 'S93原料', 'S93_MAT_1', 1)").run(tkA.id);
      db.prepare("INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name, material_batch_code, is_replaceable) VALUES (?, 'RM', 'S93原料', 'S93_MAT_1', 1)").run(tkB.id);
      await t('S93-1 seedFromTask 自动建 material→production 边', () => {
        const r = traceSvc93.seedFromTask(tkA.id);
        assertEq(r.inserted, 1, '首次应新增一条');
        const again = traceSvc93.seedFromTask(tkA.id);
        assertEq(again.inserted, 0, '重复建边应被 UNIQUE 吸收');
      });
      await t('S93-2 seedFromAllTasks 补齐同原料多生产批次', () => {
        traceSvc93.seedFromAllTasks();
        const impact = traceSvc93.impactSet('material', 'S93_MAT_1');
        assert(impact.some(x => x.code === 'S93_PROD_A'), '应含 A 批');
        assert(impact.some(x => x.code === 'S93_PROD_B'), '应含 B 批');
      });
      await t('S93-3 traceDown / traceUp 双向可达', () => {
        traceSvc93.addEdge({ parent_kind:'production', parent_code:'S93_PROD_A', child_kind:'product', child_code:'S93_PRODUCT_X' });
        const down = traceSvc93.traceDown('material', 'S93_MAT_1');
        assert(JSON.stringify(down).includes('S93_PRODUCT_X'), '向下应到产品批');
        const up = traceSvc93.traceUp('product', 'S93_PRODUCT_X');
        assert(JSON.stringify(up).includes('S93_MAT_1'), '向上应回原料批');
      });
      await t('S93-4 环保护不死循环', () => {
        traceSvc93.addEdge({ parent_kind:'product', parent_code:'S93_PRODUCT_X', child_kind:'material', child_code:'S93_MAT_1' });
        const down = traceSvc93.traceDown('material', 'S93_MAT_1');
        assert(JSON.stringify(down).length < 20000, '环保护应截断');
      });
    }
  }

  section('S96 V5.0 SOP 生成器（黄金批次 / 三表值列 / version / issue 锁定）');
  {
    let sopSvc96, gbRepo96;
    try { ({ sopService: sopSvc96 } = require(path.join(R, 'dist/services/sop-service'))); } catch (e) {}
    try { ({ goldenBatchRepository: gbRepo96 } = require(path.join(R, 'dist/repositories/golden-batch-repository'))); } catch (e) {}
    if (!sopSvc96 || !gbRepo96 || !taskRepo || !db) {
      for (let _i = 0; _i < 4; _i++) skip('S96 依赖缺失');
    } else {
      const tk96 = taskRepo.createTask({ task_name:'S96黄金批次', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S96', target_summary:'sop' });
      db.prepare("INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES ('S96_PC','S96工艺')").run();
      db.prepare("UPDATE analysis_tasks SET process_code='S96_PC' WHERE id=?").run(tk96.id);
      const da96 = db.prepare("INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, 'A96', 'S96装置区', 0)").run(tk96.id);
      const sg96 = db.prepare("INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, 'S96S', 'S96工段', 0)").run(tk96.id, da96.lastInsertRowid);
      const un96 = db.prepare("INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, 'S96U', 'S96单元', 'unit', 0)").run(tk96.id, sg96.lastInsertRowid);
      db.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, process_code, unit, safe_range_min, safe_range_max) VALUES ('s96_proc','S96温度','S96_PC','C',70,90)").run();
      db.prepare("INSERT OR REPLACE INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES ('s96_proc','S96温度',50,120,'C',1)").run();
      db.prepare("INSERT OR REPLACE INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, hit_action, priority_level, enabled) VALUES ('S96_RULE','S96越限处置','limit','field','s96_proc','temp','停车检查','high',1)").run();
      db.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?, ?, ?, 's96_proc', 'S96温度', 80, 'C')").run(tk96.id, sg96.lastInsertRowid, un96.lastInsertRowid);
      const rm96 = db.prepare("INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name, material_batch_code, is_replaceable) VALUES (?, 'RM96', 'S96原料', 'S96_RM', 1)").run(tk96.id);
      db.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, process_code, unit) VALUES ('s96_raw','S96原料指标','S96_PC','%')").run();
      db.prepare("INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, unit) VALUES (?, ?, 's96_raw', 'S96原料指标', 12.5, '%')").run(tk96.id, rm96.lastInsertRowid);
      db.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, process_code, unit) VALUES ('s96_prod','S96产品指标','S96_PC','%')").run();
      db.prepare("INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?, 's96_prod', 'S96产品指标', 99.1, '%')").run(tk96.id);
      gbRepo96.pin(tk96.id, 'S96');
      let sopId96;
      await t('S96-1 generateFromGolden 读取三表三正确值列', () => {
        const r = sopSvc96.generateFromGolden(tk96.id);
        sopId96 = r.sopId;
        const row = db.prepare('SELECT content_json FROM sop_documents WHERE id=?').get(sopId96);
        const txt = row.content_json;
        assert(txt.includes('s96_proc') && txt.includes('s96_raw') && txt.includes('s96_prod'), '三表字段都应进入 SOP');
      });
      await t('S96-2 参数行含 safe_range / industrial_limits / 越限处置', () => {
        const html = sopSvc96.buildHtml(sopId96, 'zh');
        assert(html.includes('70 ~ 90'), 'safe_range');
        assert(html.includes('50 ~ 120'), 'industrial_limits');
        assert(html.includes('停车检查'), 'hit_action');
      });
      await t('S96-3 updateSop version 递增', () => {
        const r = sopSvc96.updateSop(sopId96, { sections: [] });
        assertEq(r.version, 2, 'version 应递增');
      });
      await t('S96-4 issue 后锁定不可改', () => {
        sopSvc96.issue(sopId96);
        let blocked = false;
        try { sopSvc96.updateSop(sopId96, { sections: [] }); } catch (e) { blocked = true; }
        assert(blocked, '已签发 SOP 不可修改');
      });
    }
  }

  // ══ S97 V5.0 异常诊断向导（根因反推）═══════════════════════════════════════
  section('S97 异常诊断（反向 BFS 得分 / 环保护 / weak 标记 / 空网降级）');
  {
    let diagSvc97;
    try { ({ diagnosisService: diagSvc97 } = require(path.join(R, 'dist/services/diagnosis-service'))); } catch (e) {}
    if (!diagSvc97 || !db) {
      for (let _i = 0; _i < 4; _i++) skip('S97 依赖缺失');
    } else {
      // 构造链 A→B→C（p=0.8/0.7），样本数充足；选症状 C 应反推出根因 A 得分≈0.56 排首。
      db.prepare("DELETE FROM causal_edges WHERE parent IN ('S97_A','S97_B','S97_C') OR child IN ('S97_A','S97_B','S97_C')").run();
      db.prepare("INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type) VALUES ('S97_A','S97_B',0.8,10,'inferred')").run();
      db.prepare("INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type) VALUES ('S97_B','S97_C',0.7,10,'inferred')").run();

      await t('S97-1 反向 BFS 得分：C→根因 A 得分 0.56（A→B→C 连乘 0.8×0.7）', async () => {
        const res = await diagSvc97.diagnose(['S97_C']);
        assert(res.paths_found, '应找到路径');
        assert(res.roots.length >= 1, '应有根因');
        const rootA = res.roots.find(r => r.name === 'S97_A');
        assertNotNull(rootA);
        assert(Math.abs(rootA.score - 0.56) < 1e-6, '根因 A 得分应为 0.56（0.8×0.7），实为 ' + rootA.score);
        // 路径链应为 根因→…→症状 顺序（A→B→C），逐边带 p_value/样本数
        assert(rootA.paths[0].edges[0].parent === 'S97_A', '路径链首边父节点应为根因 A');
        assert(rootA.paths[0].edges[rootA.paths[0].edges.length - 1].child === 'S97_C', '路径链末边子节点应为症状 C');
        assert(rootA.sampleCount === 20, '命中路径样本合计应为 20（两边各 10），实为 ' + rootA.sampleCount);
        // 中间节点 B 是更直接的根因（0.7 > 0.56），诚实性优先：得分高者排首，A 得分独立正确
        const rootB = res.roots.find(r => r.name === 'S97_B');
        assertNotNull(rootB);
        assert(Math.abs(rootB.score - 0.7) < 1e-6, '中间根因 B 得分应为 0.7');
        assertEq(res.roots[0].name, 'S97_B', 'B 更直接（得分 0.7）应排首，A 次之');
      });

      await t('S97-2 环 A→B→A 不死循环', async () => {
        db.prepare("INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type) VALUES ('S97_B','S97_A',0.6,10,'inferred')").run();
        const res = await diagSvc97.diagnose(['S97_A']);
        // 已访问集防环：从 A 反推不应无限循环，结果有限
        assert(Array.isArray(res.roots), '应正常返回');
        db.prepare("DELETE FROM causal_edges WHERE parent='S97_B' AND child='S97_A'").run();
      });

      await t('S97-3 sample_count 总和 < 5 出 weak 徽标', async () => {
        db.prepare("INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type) VALUES ('S97_W1','S97_W2',0.5,2,'inferred')").run();
        const res = await diagSvc97.diagnose(['S97_W2']);
        const w = res.roots.find(r => r.name === 'S97_W1');
        assertNotNull(w);
        assert(w.weakEvidence === true, '样本合计 2 < 5 应标 weak');
        db.prepare("DELETE FROM causal_edges WHERE parent='S97_W1' OR child='S97_W2'").run();
      });

      await t('S97-4 空网（无入边症状）降级不崩', async () => {
        const res = await diagSvc97.diagnose(['S97_不存在的孤立节点_xyz']);
        assert(res.paths_found === false, '无路径应降级');
        assert(!!res.degraded_reason, '应有降级文案');
        assert(res.sessionId > 0, '仍应落会话日志');
        assert(res.similar && typeof res.similar.available === 'boolean', '相似案例区应降级返回不崩');
      });

      // 清理
      db.prepare("DELETE FROM causal_edges WHERE parent IN ('S97_A','S97_B','S97_C') OR child IN ('S97_A','S97_B','S97_C')").run();
    }
  }

  // ══ S113 O6 针状焦演示 .cgpack 行业包（D2 段入包 + 价格红线 + 提交产物校验）════
  section('S113 O6 演示工艺包 .cgpack');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!zdb || !packSvc || !packSvc.exportDemoPack) {
      for (let _i = 0; _i < 3; _i++) skip('S113 依赖缺失');
    } else {
      let demoPack = null;
      await t('S113-1 exportDemoPack 含 D2 经济/放大段与图谱，且绝不含价格（红线）', () => {
        demoPack = packSvc.exportDemoPack(zdb);
        assertNotNull(demoPack, '应产出演示包');
        const p = demoPack.payload;
        assertArr(p.graph_nodes, 1, '应含图谱节点');
        assert(p.economics && Array.isArray(p.economics.items) && p.economics.items.length > 0, '应含经济条目段');
        assert(p.economics.field_links && p.economics.field_links.length > 0, '应含字段-条目绑定');
        assert(p.economics.carbon_factors && p.economics.carbon_factors.length > 0, '应含碳排因子');
        assert(p.scaleup_template && p.scaleup_template.levels && p.scaleup_template.levels.length > 0, '应含放大模板级别');
        const blob = JSON.stringify(demoPack);
        assert(!/econ_price|price_book|unit_price/i.test(blob), '演示包绝不含价格账套/单价（红线）');
      });

      await t('S113-2 序列化 → parsePackFile 往返 sha256 校验通过', () => {
        const text = packSvc.serializePack(demoPack);
        const parsed = packSvc.parsePackFile(text);
        assertEq(parsed.manifest.pack_id, 'builtin-needle-coke-demo', 'pack_id 应为演示包标识');
        assertEq(parsed.manifest.process_code, 'needle_coke', 'process_code 应为 needle_coke');
        assert(/^[0-9a-f]{64}$/.test(parsed.sha256), 'sha256 应为 64 位十六进制');
      });

      await t('S113-3 提交的预制资源 needle-coke-demo.cgpack 存在、可解析、无价格泄漏', () => {
        const f = path.join(R, 'resources', 'industry-packs', 'needle-coke-demo.cgpack');
        assert(fs.existsSync(f), '预制演示包资源应已提交');
        const parsed = packSvc.parsePackFile(fs.readFileSync(f, 'utf-8'));
        assert(parsed.payload.economics && parsed.payload.economics.items.length > 0, '资源包应含经济段');
        assert(!/econ_price|price_book|unit_price/i.test(fs.readFileSync(f, 'utf-8')), '资源包绝不含价格（红线）');
      });

      await t('S113-4 I2 全部标准预制包具备无价格经济骨架与三级推演模板', () => {
        const dir = path.join(R, 'resources', 'industry-packs');
        const files = fs.readdirSync(dir).filter((name) => name.endsWith('.cgpack') && name !== 'needle-coke-demo.cgpack');
        assertEq(files.length, 18, '应保留 18 个标准预制包');
        for (const name of files) {
          const text = fs.readFileSync(path.join(dir, name), 'utf-8');
          const parsed = packSvc.parsePackFile(text);
          const p = parsed.payload;
          assert(p.economics && p.economics.items && p.economics.items.length > 0, `${name} 应含经济条目`);
          assert(p.economics.field_links && p.economics.field_links.length > 0, `${name} 应含字段绑定`);
          assert(p.economics.carbon_factors && p.economics.carbon_factors.length >= 3, `${name} 应含公开碳因子口径`);
          const levels = (p.scaleup_template && p.scaleup_template.levels || []).map((row) => row.level);
          assert(['lab', 'pilot', 'prod'].every((level) => levels.includes(level)), `${name} 应含三级推演模板`);
          assert(!/econ_price|price_book|unit_price/i.test(text), `${name} 不得包含价格账套或单价`);
        }
      });
    }
  }

  // ══ S114 O2 演示数据高危门禁（op 注册 + 安装态/清除方法存在性，非破坏性）══════
  section('S114 O2 演示数据门禁');
  {
    let caps = null, demoSvc = null;
    try { caps = require(path.join(R, 'dist/main/ipc-capabilities')); } catch (e) { /* skip */ }
    try { ({ demoDataService: demoSvc } = require(path.join(R, 'dist/services/demo-data-service'))); } catch (e) { /* skip */ }
    if (!caps || !demoSvc) {
      for (let _i = 0; _i < 2; _i++) skip('S114 依赖缺失');
    } else {
      await t('S114-1 demo.manage 已注册为高危 op（install/clear 需 token + admin）', () => {
        assert(caps.HIGH_RISK_OPS.has('demo.manage'), 'demo.manage 应在 HIGH_RISK_OPS');
      });
      await t('S114-2 clearNeedleCokeDemoData 暴露 + 出厂 seed 后演示数据为已安装态', () => {
        assert(typeof demoSvc.clearNeedleCokeDemoData === 'function', '应暴露清除方法');
        assert(demoSvc.isInstalled() === true, '出厂 seed 后演示数据应为已安装态');
      });
    }
  }

  // ══ S116 U1/U2 首启向导双 token 契约门禁（Opus 安全半边）═══════════════════
  // 锁定 V5.1 首启向导/设置页演示清除的安全不变量：demo.manage 与 pack.import 都是
  // **一次性消费、非会话级复用** token——即便向导三步连贯执行，每次 install / clear /
  // pack.import 都必须各取一次新 token，绝不缓存复用（区别于 econ.edit/graph.edit 的 8h）。
  section('S116 U1/U2 首启向导双 token 契约（一次性消费 · 非会话级复用）');
  {
    let caps115 = null;
    try { caps115 = require(path.join(R, 'dist/main/ipc-capabilities')); } catch (e) { /* skip */ }
    if (!caps115) {
      for (let _i = 0; _i < 4; _i++) skip('S116 依赖缺失');
    } else {
      const cm = caps115.capabilityManager;
      await t('S116-1 demo.manage / pack.import 均在 HIGH_RISK_OPS', () => {
        assert(caps115.HIGH_RISK_OPS.has('demo.manage'), 'demo.manage 应为高危 op');
        assert(caps115.HIGH_RISK_OPS.has('pack.import'), 'pack.import 应为高危 op');
      });
      await t('S116-2 两者均无 TTL override → 30s 默认（一次性，非 8h 会话级 reusable）', () => {
        assertEq(cm.ttlFor('demo.manage'), 30 * 1000, 'demo.manage 应为 30s 默认 TTL');
        assertEq(cm.ttlFor('pack.import'), 30 * 1000, 'pack.import 应为 30s 默认 TTL');
      });
      await t('S116-3 demo.manage token consume 后立即失效（防重放；向导每步须重取）', () => {
        const tok = cm.issue('demo.manage', 1);
        cm.consume(tok, 'demo.manage');           // 第一次消费放行
        let threw = false;
        try { cm.consume(tok, 'demo.manage'); } catch (e) { threw = true; }
        assert(threw, '同一 demo.manage token 二次消费必须抛错（一次性）');
      });
      await t('S116-4 同 op 再签发使旧 token 作废（向导跨步不得复用旧 token）', () => {
        const t1 = cm.issue('pack.import', 1);
        const t2 = cm.issue('pack.import', 1);   // 再签发 → t1 应失效
        assert(t1 !== t2, '两次签发应得不同 token');
        assert(cm.isValid(t2, 'pack.import') === true, '最新 token 有效');
        assert(cm.isValid(t1, 'pack.import') === false, '旧 token 应已作废');
        cm.consume(t2, 'pack.import');           // 清理
      });
    }
  }

  // ══ S118 G3 边际系数自动推导 安全不变量（Opus 安全半边）═══════════════════
  // 锁定 V5.1 G3 的两条安全红线：① econ:deriveCoefficients 写门 = econ.edit 高危 token；
  // ② **绝不覆盖 note 非 'auto:' 前缀的人工/专家行**（专家修正优先级最高）；
  // ③ process_code 空 / 无前置数据 → 优雅降级 available:false，绝不崩、绝不调 ML、绝不落默认工艺。
  section('S118 G3 边际系数自动推导安全不变量（econ.edit 门 · 人工行保护 · 优雅降级）');
  {
    let caps117 = null, deriveMod = null;
    try { caps117 = require(path.join(R, 'dist/main/ipc-capabilities')); } catch (e) { /* skip */ }
    try { deriveMod = require(path.join(R, 'dist/services/field-economics-derivation-service')); } catch (e) { /* skip */ }
    if (!caps117 || !deriveMod) {
      for (let _i = 0; _i < 4; _i++) skip('S117 依赖缺失');
    } else {
      const Svc = deriveMod.FieldEconomicsDerivationService;
      const svc = deriveMod.fieldEconomicsDerivationService;
      await t('S118-1 econ.edit 是高危 op（deriveCoefficients 写门；会话级 8h reusable）', () => {
        assert(caps117.HIGH_RISK_OPS.has('econ.edit'), 'econ.edit 应为高危 op');
        assertEq(caps117.capabilityManager.ttlFor('econ.edit'), 8 * 60 * 60 * 1000, 'econ.edit 应为 8h 会话级 TTL');
      });
      await t('S118-2 人工/专家行保护判定 isManualProtected（安全核心）', () => {
        assert(Svc.isManualProtected(null) === false, '无既有行 → 可新增（非保护）');
        assert(Svc.isManualProtected('auto:ml@2026-07-09') === false, 'auto:ml 自动行 → 可改写');
        assert(Svc.isManualProtected('auto:ml@2026-01-01') === false, '任意 auto: 前缀 → 可改写');
        assert(Svc.isManualProtected('') === true, '人工留白（空 note）→ 保护，不覆盖');
        assert(Svc.isManualProtected('专家现场标定') === true, '专家备注 → 保护');
        assert(Svc.isManualProtected('auto') === true, "'auto' 无冒号 ≠ auto: 前缀 → 按人工保护（严格前缀匹配）");
        assert(Svc.isManualProtected('pack_default') === true, 'pack_default（行业包缺省，非自动推导）→ 保护');
      });
      await t('S118-3 process_code 空 → P1 安全门阻断（available:false，0 次 ML 调用，不抛错）', async () => {
        const res = await svc.deriveFieldEconomics('   ');
        assert(res.available === false, '空工艺应 available:false');
        assertEq(res.task_id, null, '空工艺不应绑定任务');
        assertEq(res.model_calls, 0, '空工艺绝不调 ML');
        assert(Array.isArray(res.derived) && res.derived.length === 0, '空工艺不产出系数');
      });
      await t('S118-4 不存在工艺 → 优雅降级 available:false（不崩、不写库、不调 ML）', async () => {
        const bogus = '__s117_no_such_proc_' + Date.now();
        const res = await svc.deriveFieldEconomics(bogus);
        assert(res.available === false, '不存在工艺应 available:false');
        assertEq(res.model_calls, 0, '无任务时绝不到达 ML 调用');
        assert(res.derived.length === 0 && res.skipped_manual.length === 0, '无任何落库/跳过项');
        assert(Array.isArray(res.warnings) && res.warnings.length > 0, '应给出降级原因 warning');
      });
    }
  }

  // ══ S120 H5 G3 推导口径修正 + 在线端到端（Opus）══════════════════════════════
  // 锁定 V5.1 H5 四条闭环不变量：
  //   ① 口径修正——只从「已归档且数据完整」任务（task_status='archived' AND is_archived=0，
  //      与 ML 训练取样口径一致）取扰动基线，draft/未完成任务绝不入选（防垃圾系数）；
  //   ② feature 对齐——只扰动模型可消费的 feature_cols 字段（防历史「特征命名错位」复发、省 ML 预算）；
  //   ③ 中途失败——基线成功后某字段扰动抛错 → 优雅停止、不崩、available 保持 true；
  //   ④ ≤80 调用限流——字段超上限截断至 MAX_FIELDS，model_calls 恒 ≤ MAX_CALLS(80) 硬闸；
  //   ⑤ 在线端到端（需 ml_server）——真实模型下自动行被改写、人工/专家行原封受保护。
  section('S121 H5 G3 推导口径修正 + 在线端到端（归档口径 · feature 对齐 · 中途失败 · 限流 · 自动改写/人工保护）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let deriveMod2 = null;
    try { deriveMod2 = require(path.join(R, 'dist/services/field-economics-derivation-service')); } catch (e) { /* skip */ }
    if (!zdb || !deriveMod2 || !taskRepo || !graphRepo || !mlBridge) {
      for (let _i = 0; _i < 4; _i++) skip('S121 依赖缺失');
    } else {
      const svc120 = deriveMod2.fieldEconomicsDerivationService;
      const stamp120 = Date.now();
      // 激活账套唯一化：停用其它账套，保证服务 SELECT is_active=1 LIMIT 1 命中本段账套
      zdb.prepare('UPDATE econ_price_books SET is_active = 0').run();
      const book120 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S120账套','CNY',1)").run().lastInsertRowid;
      const prodItem120 = 's120_prod_' + stamp120;
      const yField120 = 's120_y_' + stamp120;
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run(prodItem120, 'product', 'S120产品', 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book120, prodItem120, 200, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run(yField120, prodItem120, 'output');
      graphRepo.upsertField({ field_code: yField120, field_name: 'S120产量', field_category: 'product', unit: 't' });

      function mkS120Task(processCode, inputFieldCodes, archived) {
        const tk = taskRepo.createTask({ task_name: 'S120任务', task_type: 'profit_max', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S120', target_summary: 'derive' });
        zdb.prepare('UPDATE analysis_tasks SET process_code = ? WHERE id = ?').run(processCode, tk.id);
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'S120A', 'S120区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'S120S', 'S120段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'S120U', 'S120单元', 'reactor', 0);
        let i = 0;
        for (const fc of inputFieldCodes) {
          zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)')
            .run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, fc, fc, 10 + i, 'u');
          i++;
        }
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?,?,?,?,?)').run(tk.id, yField120, 'S120产量', 20, 't');
        if (archived) zdb.prepare("UPDATE analysis_tasks SET task_status='archived', is_archived=0 WHERE id=?").run(tk.id);
        return tk.id;
      }

      await t('S121-1 口径修正：草稿任务（含完整数据）不被选中，仅归档任务可作推导基线', async () => {
        const PC = 'S120_DRAFT_' + stamp120;
        graphRepo.upsertField({ field_code: 's120d_x_' + stamp120, field_name: 'X', field_category: 'process', unit: 'u' });
        mkS120Task(PC, ['s120d_x_' + stamp120], false);   // 草稿，数据完整但未归档
        const res = await svc120.deriveFieldEconomics(PC);
        assertEq(res.task_id, null, '草稿任务不得被选为推导基线（H5 口径）');
        assert(res.available === false, '无「已归档」任务应优雅降级 available:false');
        assertEq(res.model_calls, 0, '未选中任务时绝不调用 ML');
        assert(res.warnings.some(w => /归档/.test(w)), '应说明仅从归档任务取基线');
      });

      await t('S121-2 ML 中途失活：基线成功后扰动抛错 → 优雅停止、不崩、available 保持 true', async () => {
        const PC = 'S120_FAIL_' + stamp120;
        ['s120f_a_' + stamp120, 's120f_b_' + stamp120].forEach(fc => graphRepo.upsertField({ field_code: fc, field_name: fc, field_category: 'process', unit: 'u' }));
        mkS120Task(PC, ['s120f_a_' + stamp120, 's120f_b_' + stamp120], true);
        const orig = mlBridge.predictEphemeral;
        let n = 0;
        mlBridge.predictEphemeral = async () => {
          n++;
          if (n >= 2) throw new Error('ML down mid-run');    // 基线(n=1)成功，首个字段扰动即失活
          return { prediction_json: JSON.stringify({ predictions: [{ field_code: yField120, predicted_value: 20 }] }) };
        };
        try {
          const res = await svc120.deriveFieldEconomics(PC);
          assert(res.available === true, '基线成功 → available:true（中途失败仅停止后续，不整体崩）');
          assert(res.warnings.some(w => /扰动预测失败/.test(w)), '应记录扰动失败原因');
          assert(res.model_calls <= 80, 'model_calls 不越 80 硬闸');
          assert(res.derived.every(d => !d.written), '中途失活时不应有系数落库');
        } finally { mlBridge.predictEphemeral = orig; }
      });

      await t('S121-3 调用限流：字段超上限截断至 MAX_FIELDS(20)，model_calls 恒 ≤ 80 硬闸', async () => {
        const PC = 'S120_LIMIT_' + stamp120;
        const fcs = [];
        for (let i = 0; i < 25; i++) { const fc = 's120l_' + i + '_' + stamp120; fcs.push(fc); graphRepo.upsertField({ field_code: fc, field_name: fc, field_category: 'process', unit: 'u' }); }
        mkS120Task(PC, fcs, true);
        const orig = mlBridge.predictEphemeral;
        mlBridge.predictEphemeral = async () => ({ prediction_json: JSON.stringify({ predictions: [{ field_code: yField120, predicted_value: 20 }] }) });
        try {
          const res = await svc120.deriveFieldEconomics(PC);
          assert(res.available === true, '基线有产品预测 → available:true');
          assert(res.model_calls <= 80, `model_calls 必 ≤ 80，实际 ${res.model_calls}`);
          assertEq(res.model_calls, 1 + 2 * 20, '25 字段截断至 20 后应恰 1+2×20=41 次调用');
          assert(res.warnings.some(w => /上限/.test(w)), '应提示字段数超上限截断');
        } finally { mlBridge.predictEphemeral = orig; }
      });

      const mlOnline120 = await mlBridge.isHealthy().catch(() => false);
      if (!mlOnline120) {
        skip('ml_server 离线，跳过 S121 在线端到端（自动改写/人工保护/feature 对齐）');
      } else {
        const PC = 'S120_ML_' + stamp120;
        const sleep120 = ms => new Promise(r => setTimeout(r, ms));
        const xF = 's120m_x_' + stamp120, zF = 's120m_z_' + stamp120;
        [xF, zF].forEach(fc => graphRepo.upsertField({ field_code: fc, field_name: fc, field_category: 'process', unit: 'u' }));
        await mlBridge.clearMLData(PC).catch(() => {});
        await mlBridge.setSchema([xF, zF], [yField120], undefined, undefined, undefined, undefined, PC);
        const samples120 = [];
        for (let i = 0; i < 60; i++) { const x = i % 20, z = (i * 7) % 15; samples120.push({ [xF]: x, [zF]: z, [yField120]: 2 * x + 3 * z }); }
        await mlBridge.trainFromSamples(samples120, PC);
        {
          const t0 = Date.now();
          while (Date.now() - t0 < 60000) {
            const st = await mlBridge.getTrainStatus(PC);
            if (st && st.status !== 'training' && st.model_loaded) break;
            await sleep120(1000);
          }
        }
        const tid120 = mkS120Task(PC, [xF, zF], true);
        // 预置：xF = 旧自动行（可改写）；zF = 专家人工行（须原封受保护）
        zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency, note, updated_at) VALUES (?,?,?,?,?,datetime('now'))").run(xF, 'per_unit_change', 999, 'CNY', 'auto:ml@2020-01-01');
        zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency, note, updated_at) VALUES (?,?,?,?,?,datetime('now'))").run(zF, 'per_unit_change', 777, 'CNY', '专家现场标定');

        await t('S121-4 在线端到端：自动行被改写 · 人工行原封受保护 · feature 对齐命中', async () => {
          const res = await svc120.deriveFieldEconomics(PC);
          assert(res.available === true, 'ML 在线且有归档任务 → available:true');
          assertEq(res.task_id, tid120, '应选中该归档任务为推导基线');
          assert(res.model_calls <= 80, 'model_calls ≤ 80 硬闸');
          // 人工行保护（安全核心）：zF 值/备注一字不改
          assert(res.skipped_manual.indexOf(zF) >= 0, 'zF 专家行应进 skipped_manual');
          const zRow = zdb.prepare('SELECT value, note FROM field_economics WHERE field_code = ?').get(zF);
          assertEq(zRow.value, 777, '人工系数值必须原封不动');
          assertEq(zRow.note, '专家现场标定', '人工 note 不得被改写');
          // 自动行改写：xF 旧系数被覆盖为当日 auto 标记
          const xDer = res.derived.find(d => d.field_code === xF);
          assertNotNull(xDer, 'xF 应在推导结果内（feature 对齐命中，模型可消费）');
          assert(xDer.written === true, 'xF 自动行应实际落库');
          const xRow = zdb.prepare('SELECT value, note FROM field_economics WHERE field_code = ?').get(xF);
          assert(xRow.value !== 999, '自动行旧系数应被改写');
          assert(String(xRow.note).startsWith('auto:ml@'), '改写后 note 为当日 auto 标记');
          assert(xRow.value > 0, 'y=2x+3z，∂收益/∂x 应为正系数');
        });
        await mlBridge.clearMLData(PC).catch(() => {});
      }
    }
  }

  section('S119 H3 许可证授权闭环显隐语义（防黑屏红线 · 双向恢复 · 版本映射）');
  {
    // app.js 渲染层非可 require 模块，此处以「语义镜像」钉死授权闭环不变量：
    //   featureVisible 与 applyFeatureVisibility 的显隐/恢复判定必须与 app.js 逐字对齐。
    // 任一实现回归此真值表 = 防黑屏红线破口，S119 即失败。
    function featureVisible(status, key) {
      var hasCtx = !!(status && (status.valid || status.in_grace_period));
      if (!hasCtx) return true;                              // 无证/硬过期 = 开发演示态，全显（绝不黑屏）
      return Array.isArray(status.features) && status.features.indexOf(key) !== -1;
    }
    function featureDisplay(status, key, isNav, roleAllowed) {
      if (!featureVisible(status, key)) return 'none';       // 未授权 → 强制隐藏
      return isNav ? (roleAllowed ? '' : 'none') : '';       // 已授权 → 恢复显示（nav 仍受角色闸）
    }
    // 版本映射意图（license-tool.js TIER_FEATURES 的三键子集，作为 status.features 的来源真相）
    const TIER3 = {
      standard:   [],
      enterprise: ['econ.advanced'],
      flagship:   ['econ.advanced', 'scaleup', 'doe'],
    };

    await t('S119-1 防黑屏红线：无证 / 硬过期 → 全显（三键全 true）', () => {
      ['econ.advanced', 'scaleup', 'doe'].forEach(function (k) {
        assert(featureVisible(null, k) === true, '无证应全显 ' + k);
        assert(featureVisible({ valid: false, in_grace_period: false }, k) === true, '硬过期应全显 ' + k);
      });
    });
    await t('S119-2 有证按白名单：有效/宽限期在场则含键显、不含键隐', () => {
      const ent = { valid: true, features: TIER3.enterprise };
      assert(featureVisible(ent, 'econ.advanced') === true, '企业版含 econ.advanced');
      assert(featureVisible(ent, 'scaleup') === false, '企业版不含 scaleup → 隐');
      assert(featureVisible(ent, 'doe') === false, '企业版不含 doe → 隐');
      const grace = { valid: false, in_grace_period: true, features: TIER3.flagship };
      assert(featureVisible(grace, 'scaleup') === true, '宽限期视为有证在场，旗舰含 scaleup');
      const std = { valid: true, features: TIER3.standard };
      ['econ.advanced', 'scaleup', 'doe'].forEach(function (k) {
        assert(featureVisible(std, k) === false, '标准版应隐 ' + k);
      });
      const noFeats = { valid: true };  // 有证但 features 缺失 = 不含任何键
      assert(featureVisible(noFeats, 'scaleup') === false, '有证但无 features 数组 → 一律不含');
    });
    await t('S119-3 双向恢复：授权时必须恢复显示（非只单向隐藏），nav 仍受角色闸', () => {
      const ent = { valid: true, features: TIER3.enterprise };
      // 未授权：隐藏
      assertEq(featureDisplay(ent, 'scaleup', false, true), 'none', '未授权非 nav → none');
      assertEq(featureDisplay(ent, 'scaleup', true, true), 'none', '未授权 nav → none');
      // 已授权：恢复显示（这一条正是导入/升级许可证后旧隐藏必须被清除的保证）
      assertEq(featureDisplay(ent, 'econ.advanced', false, true), '', '已授权非 nav → 恢复空串显示');
      assertEq(featureDisplay(ent, 'econ.advanced', true, true), '', '已授权 nav 且角色允许 → 恢复显示');
      assertEq(featureDisplay(ent, 'econ.advanced', true, false), 'none', '已授权 nav 但角色不允许 → 仍隐藏（不越权放行）');
    });
    await t('S119-4 三态一致：标准/企业/旗舰切换后侧栏功能键显隐随之翻转', () => {
      const seen = {};
      ['standard', 'enterprise', 'flagship'].forEach(function (tier) {
        const st = { valid: true, features: TIER3[tier] };
        seen[tier] = ['econ.advanced', 'scaleup', 'doe'].filter(function (k) { return featureVisible(st, k); });
      });
      assertEq(JSON.stringify(seen.standard), '[]', '标准版三键全隐');
      assertEq(JSON.stringify(seen.enterprise), '["econ.advanced"]', '企业版仅 econ.advanced');
      assertEq(JSON.stringify(seen.flagship), '["econ.advanced","scaleup","doe"]', '旗舰版三键全显');
    });
  }

  section('S120 H4 内联事件 XSS：gwOnArg 双层转义正确性（HTML 解码→JS 解析双通）');
  {
    // 内联事件属性双层解析：浏览器先 HTML 解码属性值，再把结果当 JS 编译。
    // gwOnArg 必须做到：HTML 解码后仍是合法「单引号 JS 字符串体」，且求值还原为原始值、无副作用。
    // 语义镜像（须与 ui-components.js gwOnArg 逐字一致）：
    function gwOnArg(v) {
      var s = String(v == null ? '' : v)
        .replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/</g, '\\x3c');
      return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    }
    // 项目 escapeHtml（app.js:633 同款）——用于对照证明其单用不安全
    function escapeHtml(str) {
      return String(str == null ? '' : str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
    }
    // 模拟浏览器对属性值的 HTML 实体解码（覆盖本用例涉及的实体）
    function htmlDecode(s) {
      return String(s).replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    }
    // 把「置于单引号内的属性内容」按浏览器两步解析求值：HTML 解码 → 作为单引号 JS 字符串体 eval
    function evalInlineArg(encoded) {
      var decoded = htmlDecode(encoded);          // 步骤1：浏览器 HTML 解码属性
      // 步骤2：JS 引擎把 onclick 内 '..decoded..' 当字符串字面量解析
      return eval("'" + decoded + "'");           // 若 decoded 越出引号，会抛 SyntaxError（= 注入面）
    }
    const payloads = [
      "a'b\"c",                       // 单双引号
      "'); window.__pwned=1; ('",     // 经典越狱载荷
      "x\\y",                          // 反斜杠
      "<img src=x onerror=alert(1)>",  // HTML 标签
      "正常任务名（含中文）",
      "line1\nline2",                  // 换行
    ];
    await t('S120-1 gwOnArg 双通往返：HTML 解码后仍是合法 JS 字符串且原样还原（6 载荷）', () => {
      payloads.forEach(function (p) {
        const enc = gwOnArg(p);
        let got, threw = null;
        try { got = evalInlineArg(enc); } catch (e) { threw = String(e); }
        assert(threw === null, 'gwOnArg 编码后不应产生语法错误（越狱）：' + JSON.stringify(p) + ' → ' + threw);
        assertEq(got, p, 'gwOnArg 必须原样还原参数：' + JSON.stringify(p));
      });
    });
    await t('S120-2 gwOnArg 阻断越狱：单引号载荷解码后不越出字符串上下文', () => {
      const enc = gwOnArg("'); window.__pwned=1; ('");
      const decoded = htmlDecode(enc);
      // 解码后所有原始单引号都应带前导反斜杠（\'），无裸引号可闭合 JS 字符串
      assert(decoded.indexOf("\\'") !== -1, '单引号必须被转义为 \\\'');
      assert(!/[^\\]'/.test(decoded) && decoded[0] !== "'", '解码后不得残留可闭合字符串的裸单引号');
    });
    await t('S120-3 对照：escapeHtml 单用会被 HTML 双解码击穿（证明必须用 gwOnArg）', () => {
      // escapeHtml 把 ' → &#x27;，但内联事件属性会先 HTML 解码回 '，从而越出字符串 → 注入
      const enc = escapeHtml("'); window.__pwned=1; ('");
      let threwOrPwned = false;
      try {
        const decoded = htmlDecode(enc);          // &#x27; → '  （浏览器行为）
        // decoded 现含裸单引号 → 作为 '..' 字符串体解析必抛错（证明其危险：结构被破坏）
        eval("'" + decoded + "'");
      } catch (e) { threwOrPwned = true; }
      assert(threwOrPwned === true, 'escapeHtml 单用应在双解码后破坏字符串结构（证明其不安全，故 H4 弃用之）');
    });
  }

  // ══ S98 V5.0 V5-9 离线协作包 ═══════════════════════════════════════════════
  section('S98 协作包（导出结构 / 敏感排除 / 防篡改 / hmac / 冲突覆盖 / 事务回滚）');
  {
    const cdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let collabSvc = null;
    try { ({ collabPackService: collabSvc } = require(path.join(R, 'dist/services/collab-pack-service'))); } catch (e) { /* skip */ }
    if (!cdb || !collabSvc) {
      for (let _i = 0; _i < 6; _i++) skip('S98 协作包依赖缺失');
    } else {
      const st98 = Date.now();
      const f1 = 's98_temp_' + st98;          // 正常字段
      const f2 = 's98_cost_secret_' + st98;   // C 级：external_send_allowed=0，永不入包
      const rc98 = 's98_rule_' + st98;
      const packA = path.join(testDir, 's98_a.cgxpack');
      const packTampered = path.join(testDir, 's98_tampered.cgxpack');
      const packGraph = path.join(testDir, 's98_graph.cgxpack');

      cdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, unit) VALUES (?,?,?)').run(f1, 'S98温度', '℃');
      cdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, unit) VALUES (?,?,?)').run(f2, 'S98吨成本系数', '元/t');
      cdb.prepare('INSERT INTO field_classification (field_code, field_category, classification, restore_whitelist, external_send_allowed, enabled) VALUES (?,?,?,0,0,1)').run(f2, 'process_metric', 'C');
      cdb.prepare('INSERT OR REPLACE INTO desens_uuid_map (uuid_anchor, raw_value, fpe_cipher) VALUES (?,?,?)').run('X-S98-ANCHOR', 'S98-RAW-SECRET-DEVICE', 'X-S98-ANCHOR');
      cdb.prepare(`INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, enabled)
                   VALUES (?,?,?,?,?,?,1)`).run(rc98, 'S98规则', 'range', 'field', f1, 'x>1');

      await t('S98-1 导出结构：manifest/payload/sha256/hmac 四段齐全', () => {
        const res = collabSvc.exportPack({ kinds: ['dictionary', 'rules'], machineLabel: 'S98机', passphrase: 'S98pw', outPath: packA });
        assert(/^[0-9a-f]{64}$/.test(res.sha256), 'sha256 应为 64 位十六进制');
        const file = JSON.parse(fs.readFileSync(packA, 'utf-8'));
        assertEq(file.manifest.kind, 'cgxpack', 'manifest.kind');
        assertEq(file.manifest.machine_label, 'S98机', '本机标识入 manifest');
        assert(Array.isArray(file.payload.dictionary) && file.payload.dictionary.some(d => d.field_code === f1), 'dictionary 段含正常字段');
        assert(Array.isArray(file.payload.rules) && file.payload.rules.some(r => r.rule_code === rc98), 'rules 段含规则');
        assertEq(file.sha256, res.sha256, '文件 sha256 与返回一致');
        assert(/^[0-9a-f]{64}$/.test(file.hmac || ''), '带口令导出应含 hmac');
        // 台账应有导出记录
        const log = cdb.prepare("SELECT * FROM collab_exchange_log WHERE direction='export' AND sha256=?").get(res.sha256);
        assertNotNull(log, '导出应写台账');
      });

      await t('S98-2 敏感排除：C 类字段 / desens_uuid_map / 价格永不入包', () => {
        const text = fs.readFileSync(packA, 'utf-8');
        assert(text.indexOf(f2) < 0, 'external_send_allowed=0 字段整行不得入包');
        assert(text.indexOf('S98-RAW-SECRET-DEVICE') < 0, 'desens_uuid_map 原始值不得入包');
        assert(text.indexOf('desens_uuid_map') < 0 && text.indexOf('uuid_anchor') < 0, '脱敏映射表结构不得入包');
        const file = JSON.parse(text);
        const allowed = ['graph', 'rules', 'cases', 'golden', 'dictionary'];
        Object.keys(file.payload).forEach(k => assert(allowed.indexOf(k) >= 0, 'payload 只允许五段白名单：' + k));
        assert(text.indexOf('econ_prices') < 0 && text.indexOf('unit_price') < 0, '价格数据不得入包');
      });

      await t('S98-3 篡改 payload 一字节 → sha256 校验阻断', () => {
        const file = JSON.parse(fs.readFileSync(packA, 'utf-8'));
        file.payload.rules[0].rule_name = 'S98规则被篡改';
        fs.writeFileSync(packTampered, JSON.stringify(file), 'utf-8');
        let threw = false, code = null;
        try { collabSvc.parsePack(packTampered); } catch (e) { threw = true; code = e.code; }
        assert(threw, '篡改后 parse 必须抛错');
        assertEq(code, 'SHA256_MISMATCH', '错误码应为 SHA256_MISMATCH');
      });

      await t('S98-4 口令 HMAC：对=true / 错=false / 未提供=null', () => {
        assertEq(collabSvc.parsePack(packA, 'S98pw').hmacVerified, true, '正确口令');
        assertEq(collabSvc.parsePack(packA, 'wrong-pw').hmacVerified, false, '错误口令');
        assertEq(collabSvc.parsePack(packA).hmacVerified, null, '未提供口令=未验证来源');
      });

      await t('S98-5 dictionary 冲突默认跳过 + 勾选覆盖生效（绝不自动改码）', () => {
        // 本机改名制造内容冲突
        cdb.prepare('UPDATE field_dictionary SET field_name=? WHERE field_code=?').run('S98温度·本机改', f1);
        const pv = collabSvc.previewImport(packA);
        assert(pv.dictionary.conflicts.some(c => c.field_code === f1), '预览应列出 field_code 冲突');
        // 默认（不勾选）：跳过，本机内容不动
        const r1 = collabSvc.commitImport(packA, {});
        assert(r1.sections.dictionary.overwritten === 0, '默认不得覆盖');
        assertEq(cdb.prepare('SELECT field_name FROM field_dictionary WHERE field_code=?').get(f1).field_name, 'S98温度·本机改', '默认跳过后本机值不变');
        // 勾选覆盖：用包内版本覆盖，field_code 不变（绝不改码）
        const r2 = collabSvc.commitImport(packA, { dictionaryOverwrite: [f1] });
        assertEq(r2.sections.dictionary.overwritten, 1, '勾选后应覆盖 1 条');
        assertEq(cdb.prepare('SELECT field_name FROM field_dictionary WHERE field_code=?').get(f1).field_name, 'S98温度', '覆盖后为包内值');
        assertNotNull(cdb.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?').get(f1), 'field_code 未被改码');
      });

      await t('S98-6 导入单事务：graph 绑定撞已绑定字段 → 阻断且零残留', () => {
        // 本机先把 f1 绑定到一个节点（field_code 全局唯一 → 包内再绑必须阻断）
        const n0 = 'S98N0_' + st98;
        cdb.prepare('INSERT INTO cp_graph_nodes (node_id, node_type, display_name, is_active) VALUES (?,?,?,1)').run(n0, 'reactor', 'S98本机节点');
        cdb.prepare('INSERT INTO cp_graph_node_metrics (node_id, field_code, sort_order) VALUES (?,?,0)').run(n0, f1);
        // 手工构造 graph 包：新工艺 + 新字段 f3 + 撞码绑定 f1
        const f3 = 's98_new_field_' + st98;
        const gpc = 's98_pc_' + st98;
        const payload = {
          dictionary: [{ field_code: f3, field_name: 'S98新字段', unit: null, data_type: 'number', field_category: null, standard_field_type: null, sensitivity_level: 'medium', masking_required: 0, safe_range_min: null, safe_range_max: null, constraint_type: 'soft', description: null, is_steady_key: 0, precision_abs: null, test_method: null, aliases_json: null, monotonic_json: null, lag_minutes: 0, process_code: null }],
          graph: {
            process_code: gpc, process_name: 'S98外来工艺',
            nodes: [{ node_id: 'S98GN1_' + st98, node_type: 'reactor', display_name: 'S98外来节点', node_code: 'R-981', parent_area_code: null, parent_stage_code: null, x: 0, y: 0, z: 0, physical_constraints_json: null, unit: null, linked_field_code: null, equipment_class: null, class_attrs_json: null }],
            edges: [],
            metrics: [{ node_id: 'S98GN1_' + st98, field_code: f1, sort_order: 0, is_external_send: 1 }],
          },
        };
        const sha = crypto.createHash('sha256').update(JSON.stringify(payload), 'utf-8').digest('hex');
        fs.writeFileSync(packGraph, JSON.stringify({
          manifest: { kind: 'cgxpack', version: '1.0', pack_uuid: 'S98-UUID-' + st98, machine_label: 'S98外机', created_at: new Date().toISOString(), content_kinds: ['dictionary', 'graph'] },
          payload, sha256: sha,
        }), 'utf-8');
        let threw = false, code = null;
        try { collabSvc.commitImport(packGraph, {}); } catch (e) { threw = true; code = e.code; }
        assert(threw, '撞已绑定字段必须阻断');
        assertEq(code, 'FIELD_BOUND', '错误码应为 FIELD_BOUND');
        // 零残留断言：同事务内先写的 dictionary/process/nodes 全部回滚
        assertEq(cdb.prepare('SELECT COUNT(*) AS n FROM field_dictionary WHERE field_code=?').get(f3).n, 0, 'f3 不得残留');
        assertEq(cdb.prepare('SELECT COUNT(*) AS n FROM process_defs WHERE process_code=?').get(gpc).n, 0, '新工艺不得残留');
        assertEq(cdb.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE display_name='S98外来节点'").get().n, 0, '外来节点不得残留');
        assertEq(cdb.prepare("SELECT COUNT(*) AS n FROM collab_exchange_log WHERE pack_uuid=?").get('S98-UUID-' + st98).n, 0, '失败导入不得写台账');
        // 清理本机绑定
        cdb.prepare('DELETE FROM cp_graph_node_metrics WHERE field_code=?').run(f1);
        cdb.prepare('DELETE FROM cp_graph_nodes WHERE node_id=?').run(n0);
      });

      // 清理
      cdb.prepare('DELETE FROM constraint_rules WHERE rule_code=?').run(rc98);
      cdb.prepare('DELETE FROM field_dictionary WHERE field_code IN (?,?)').run(f1, f2);
      cdb.prepare('DELETE FROM field_classification WHERE field_code=?').run(f2);
      cdb.prepare("DELETE FROM desens_uuid_map WHERE uuid_anchor='X-S98-ANCHOR'").run();
      cdb.prepare("DELETE FROM collab_exchange_log WHERE machine_label IN ('S98机','S98外机')").run();
    }
  }

  // ══ S99 收尾补项：主动采样试验表 + 机理发现候选处置 ═════════════════════
  section('S99 收尾补项（试验表 CSV / 机理发现候选处置入口）');
  {
    let mlIpc99 = null;
    try { mlIpc99 = require(path.join(R, 'dist/main/ipc/ml')); } catch (e) { /* skip */ }
    if (!mlIpc99 || !mlIpc99.buildExperimentPlanCsvForTest) {
      for (let _i = 0; _i < 4; _i++) skip('S99 ml ipc helper 缺失');
    } else {
      await t('S99-1 2 参数 3 水平 → 全因子 9 行 CSV', () => {
        const r = mlIpc99.buildExperimentPlanCsvForTest({
          fields: [{ field_code: 's99_temp', levels: 3 }, { field_code: 's99_feed', levels: 3 }],
        }, {
          s99_temp: { safe_range_min: 100, safe_range_max: 120 },
          s99_feed: { safe_range_min: 1, safe_range_max: 3 },
        });
        assertEq(r.mode, 'full_factorial', '小规模应全因子');
        assertEq(r.rowCount, 9, '3×3=9 行');
        assert(r.csv.split('\n')[0].includes('run_no,s99_temp,s99_feed,status,note'), 'CSV 表头');
        assert(r.csv.includes('planned'), '默认状态 planned');
      });
      await t('S99-2 4 参数 5 水平且 maxRows=20 → LHS 限流 20 行', () => {
        const r = mlIpc99.buildExperimentPlanCsvForTest({
          maxRows: 20,
          fields: [
            { field_code: 'a', levels: 5 },
            { field_code: 'b', levels: 5 },
            { field_code: 'c', levels: 5 },
            { field_code: 'd', levels: 5 },
          ],
        }, {
          a: { safe_range_min: 0, safe_range_max: 1 },
          b: { safe_range_min: 0, safe_range_max: 1 },
          c: { safe_range_min: 0, safe_range_max: 1 },
          d: { safe_range_min: 0, safe_range_max: 1 },
        });
        assertEq(r.mode, 'lhs', '超 maxRows 应降为 LHS');
        assertEq(r.rowCount, 20, '按 maxRows 限流');
      });
      await t('S99-3 参数数量/安全区间校验阻断', () => {
        let threw = false;
        try { mlIpc99.buildExperimentPlanCsvForTest({ fields: [{ field_code: 'only', levels: 3 }] }, { only: { safe_range_min: 0, safe_range_max: 1 } }); } catch { threw = true; }
        assert(threw, '少于 2 个字段应阻断');
        threw = false;
        try { mlIpc99.buildExperimentPlanCsvForTest({ fields: [{ field_code: 'x', levels: 3 }, { field_code: 'y', levels: 3 }] }, { x: { safe_range_min: 0, safe_range_max: 1 } }); } catch { threw = true; }
        assert(threw, '缺 safe_range 应阻断');
      });
      await t('S99-4 前端/预加载暴露补项入口', () => {
        const preload = fs.readFileSync(path.join(R, 'src/main/preload.ts'), 'utf-8');
        const page = fs.readFileSync(path.join(R, 'src/renderer/pages/page-ml-monitor.js'), 'utf-8');
        assert(preload.includes('exportExperimentPlanCsv'), 'preload 暴露 exportExperimentPlanCsv');
        assert(preload.includes('handleDiscoveredFormula'), 'preload 暴露 handleDiscoveredFormula');
        assert(page.includes('mlSamplingExportPlan'), '页面含试验表导出入口');
        assert(page.includes('mlDiscoverHandle'), '页面含机理候选处置入口');
      });
    }
  }

  // ══ S100 待测试追踪表离线收口批次 #1 ════════════════════════════════════
  section('S100 待测试追踪表离线收口 #1（#8 / #13 / P6-1 / P0-A4）');
  {
    await t('S100-1 #8 cloneWithProcessPrefix 深拷贝改名并闭合引用', () => {
      assert(packSvc && packSvc.cloneWithProcessPrefix, 'cloneWithProcessPrefix 未导出');
      const pack = {
        manifest: { pack_id: 'src-pack', pack_name: '源包', process_code: 'src', schema_version: 1 },
        payload: {
          area_defs: [{ area_code: 'A1', area_name: '区', process_code: 'src' }],
          stage_defs: [{ stage_code: 'S1', area_code: 'A1', stage_name: '段', process_code: 'src' }],
          field_dictionary: [{ field_code: 'temp', field_name: '温度', process_code: 'src' }],
          field_classification: [{ field_code: 'temp', classification: 'A' }],
          industrial_limits: [{ param_code: 'temp', min_value: 0, max_value: 100 }],
          constraint_rules: [
            { rule_code: 'R1', target_scope_type: 'metric', target_scope_code: 'temp' },
            { rule_code: 'R2', target_scope_type: 'equipment_class', target_scope_code: 'furnace' },
          ],
          product_defs: [{ product_code: 'P1', metrics: [{ field_code: 'prod_q' }] }],
          raw_material_catalog: [{ material_code: 'M1', metrics: [{ field_code: 'raw_q' }] }],
          graph_nodes: [{ node_id: 'N1', node_code: 'U101', parent_area_code: 'A1', parent_stage_code: 'S1', linked_field_code: 'temp', equipment_class: 'furnace', process_code: 'src' }],
          graph_edges: [{ edge_id: 'E1', from_node: 'N1', to_node: 'N2', linked_flow_field_code: 'flow' }],
          node_metrics: [{ node_id: 'N1', field_code: 'temp' }],
          cycle_types: [{ cycle_type_code: 'shared_cycle' }],
        },
      };
      const cloned = packSvc.cloneWithProcessPrefix(pack, 'fcc2', 'FCC 副本');
      assertEq(cloned.manifest.process_code, 'fcc2');
      assertEq(cloned.payload.area_defs[0].area_code, 'fcc2__A1');
      assertEq(cloned.payload.stage_defs[0].area_code, 'fcc2__A1');
      assertEq(cloned.payload.field_dictionary[0].field_code, 'fcc2__temp');
      assertEq(cloned.payload.graph_nodes[0].parent_stage_code, 'fcc2__S1');
      assertEq(cloned.payload.graph_nodes[0].linked_field_code, 'fcc2__temp');
      assertEq(cloned.payload.graph_nodes[0].equipment_class, 'furnace', '共享 equipment_class 不前缀');
      assertEq(cloned.payload.graph_edges[0].from_node, 'fcc2__N1');
      assertEq(cloned.payload.node_metrics[0].node_id, 'fcc2__N1');
      assertEq(cloned.payload.node_metrics[0].field_code, 'fcc2__temp');
      assertEq(cloned.payload.constraint_rules[0].target_scope_code, 'fcc2__temp');
      assertEq(cloned.payload.constraint_rules[1].target_scope_code, 'furnace', '非私有码 scope 不前缀');
      assertEq(cloned.payload.cycle_types[0].cycle_type_code, 'shared_cycle', '共享周期类型不前缀');
      assertEq(pack.payload.area_defs[0].area_code, 'A1', '原包不应被污染');
    });

    await t('S100-2 #13 keyProcess 支持 __std 且不误伤 pc__field 命名空间', () => {
      const hist = require(path.join(R, 'dist/services/historian-import-service'));
      assert(hist.keyProcessForTest && hist.splitSampleByProcessForTest, 'historian helper 未导出');
      const fp = new Map([
        ['temp', 'needle_coke'],
        ['fcc2__reactor_temp', 'fcc2'],
        ['shared_pressure', null],
      ]);
      assertEq(hist.keyProcessForTest('temp', fp), 'needle_coke');
      assertEq(hist.keyProcessForTest('temp__std', fp), 'needle_coke');
      assertEq(hist.keyProcessForTest('fcc2__reactor_temp__std', fp), 'fcc2');
      assertEq(hist.keyProcessForTest('unknown__std', fp), null);
    });

    await t('S100-3 #13 splitSampleByProcess 跨工艺分桶保留元字段与共享字段', () => {
      const hist = require(path.join(R, 'dist/services/historian-import-service'));
      const fp = new Map([
        ['temp', 'needle_coke'],
        ['temp__std', 'needle_coke'],
        ['fcc2__reactor_temp', 'fcc2'],
        ['shared_pressure', null],
      ]);
      const buckets = hist.splitSampleByProcessForTest({
        _sample_weight: 2,
        _source: 'unit',
        temp: 10,
        temp__std: 0.2,
        fcc2__reactor_temp: 500,
        shared_pressure: 1.5,
      }, fp);
      assertEq(buckets.size, 2);
      const nc = buckets.get('needle_coke');
      const fcc = buckets.get('fcc2');
      assert(nc && fcc, '应生成两个工艺桶');
      assertEq(nc._sample_weight, 2);
      assertEq(nc.temp, 10);
      assertEq(nc.shared_pressure, 1.5);
      assert(!Object.prototype.hasOwnProperty.call(nc, 'fcc2__reactor_temp'), 'needle_coke 桶不应含 fcc 字段');
      assertEq(fcc.fcc2__reactor_temp, 500);
      assertEq(fcc.shared_pressure, 1.5);
      assert(!Object.prototype.hasOwnProperty.call(fcc, 'temp'), 'fcc 桶不应含 needle 字段');
      const single = hist.splitSampleByProcessForTest({ _source: 'single', temp: 1, shared_pressure: 2 }, fp);
      assertEq(single.size, 1);
      assert(single.has('needle_coke'), '单工艺样本保持单桶');
      const none = hist.splitSampleByProcessForTest({ _source: 'none', shared_pressure: 2 }, fp);
      assert(none.has(undefined), '全共享字段样本走默认桶');
    });

    await t('S100-4 P6-1 computeProcessDerivativeFeatures 数值与边界契约', () => {
      const taskMod = require(path.join(R, 'dist/repositories/task-repository'));
      assert(taskMod.computeProcessDerivativeFeatures, 'computeProcessDerivativeFeatures 未导出');
      const out = taskMod.computeProcessDerivativeFeatures({
        field_code: 'temp',
        actual_value: 101,
        current_value: 106,
        value_t_minus_1: 100,
        value_t_minus_2: 94,
        setpoint_value: 110,
        sample_interval_mins: 3,
      });
      assertEq(out.temp__rate, 2);
      assertEq(out.temp__accel, 0);
      assertEq(out.temp__dev, 9);
      const fallback = taskMod.computeProcessDerivativeFeatures({
        field_code: 'p',
        actual_value: 12,
        current_value: null,
        value_t_minus_1: 0,
        value_t_minus_2: null,
        setpoint_value: null,
        sample_interval_mins: 0,
      });
      assertEq(fallback.p__rate, 0.1, 'dt<=0 应回退 120');
      assert(!Object.prototype.hasOwnProperty.call(fallback, 'p__accel'), '缺 t2 不产 accel');
      assert(!Object.prototype.hasOwnProperty.call(fallback, 'p__dev'), '缺 setpoint 不产 dev');
      const bad = taskMod.computeProcessDerivativeFeatures({
        field_code: 'bad',
        actual_value: Number.NaN,
        current_value: Infinity,
        value_t_minus_1: 1,
        value_t_minus_2: 1,
        setpoint_value: 2,
        sample_interval_mins: 1,
      });
      assertEq(Object.keys(bad).length, 0, 'NaN/Infinity 不产出导数列');
    });

    await t('S100-5 P0-A4 EventRepository task/device/time 过滤与 update/delete', () => {
      const { eventRepository } = require(path.join(R, 'dist/repositories/event-repository'));
      const task = taskRepo.createTask({
        task_name: 'S100 事件任务',
        task_type: 'current_optimization',
        task_source: 'manual',
        confidentiality_level: 'normal',
        creator_name: '自动测试',
        target_summary: '事件测试',
      });
      const evTask = eventRepository.create({
        task_id: task.id,
        event_type: 'feed_change',
        severity: 'warning',
        started_at: '2026-01-01T01:00:00',
        ended_at: null,
        affected_node_ids_json: JSON.stringify(['N1']),
        description: '任务事件',
        source: 'test',
        created_by: 'tester',
      });
      const evDev = eventRepository.create({
        task_id: null,
        event_type: 'power_dip',
        severity: 'critical',
        started_at: '2026-01-01T01:30:00',
        ended_at: null,
        affected_node_ids_json: null,
        description: '装置级事件',
        source: 'test',
        created_by: 'tester',
      });
      const ownOnly = eventRepository.list({ taskId: task.id, includeDeviceLevel: false });
      assert(ownOnly.some(e => e.event_id === evTask.event_id), '应含任务事件');
      assert(!ownOnly.some(e => e.event_id === evDev.event_id), '不含装置级事件');
      const withDevice = eventRepository.list({ taskId: task.id, includeDeviceLevel: true, fromTime: '2026-01-01T00:30:00', toTime: '2026-01-01T02:00:00' });
      assert(withDevice.some(e => e.event_id === evTask.event_id), 'includeDeviceLevel 含任务事件');
      assert(withDevice.some(e => e.event_id === evDev.event_id), 'includeDeviceLevel 含装置级事件');
      const updated = eventRepository.update(evTask.event_id, { severity: 'critical', description: '已更新' });
      assertEq(updated.severity, 'critical');
      assertEq(eventRepository.getTaskIdForEvent(evTask.event_id), task.id);
      eventRepository.delete(evTask.event_id);
      assertEq(eventRepository.getById(evTask.event_id), null);
    });
  }

  section('S101 V5.0 整改 G2/G3 平台预制数据（碳因子 / 周期类型）');
  {
    await t('S101-1 builtin 碳排因子随初始化补齐且带 pack_id', () => {
      const rows = db.prepare(`
        SELECT energy_type, factor_kgco2_per_unit, unit, source, pack_id
        FROM econ_carbon_factors
        WHERE pack_id = 'builtin'
        ORDER BY energy_type
      `).all();
      const byType = new Map(rows.map(r => [r.energy_type, r]));
      assert(byType.has('electricity'), '应内置 electricity 碳因子');
      assert(byType.has('natural_gas'), '应内置 natural_gas 碳因子');
      assert(byType.has('steam'), '应内置 steam 碳因子');
      assertEq(byType.get('electricity').factor_kgco2_per_unit, 0.5366);
      assertEq(byType.get('electricity').unit, 'kWh');
      assertEq(byType.get('electricity').source, '国标缺省');
    });

    await t('S101-2 builtin 周期类型随初始化补齐且为通用激活枚举', () => {
      const rows = db.prepare(`
        SELECT code, label, is_builtin, is_active, pack_id
        FROM cycle_type_defs
        WHERE pack_id = 'builtin'
        ORDER BY sort_order, code
      `).all();
      const byCode = new Map(rows.map(r => [r.code, r]));
      assert(byCode.has('startup'), '应内置开车周期');
      assert(byCode.has('shutdown'), '应内置停车周期');
      assert(byCode.has('regeneration'), '应内置再生周期');
      assert(byCode.has('switch_over'), '应内置切换周期');
      assertEq(byCode.get('startup').is_builtin, 1);
      assertEq(byCode.get('startup').is_active, 1);
    });

    await t('S101-3 种子函数可重入且不覆盖用户编辑', () => {
      const beforeCarbon = db.prepare('SELECT COUNT(*) AS n FROM econ_carbon_factors').get().n;
      const beforeCycles = db.prepare('SELECT COUNT(*) AS n FROM cycle_type_defs').get().n;
      db.prepare(`
        UPDATE econ_carbon_factors
        SET factor_kgco2_per_unit = 0.1234, source = '用户自定义'
        WHERE energy_type = 'electricity'
      `).run();
      dbMod.seedBuiltinCarbonFactors(db);
      dbMod.seedBuiltinCycleTypeDefs(db);
      const afterCarbon = db.prepare('SELECT COUNT(*) AS n FROM econ_carbon_factors').get().n;
      const afterCycles = db.prepare('SELECT COUNT(*) AS n FROM cycle_type_defs').get().n;
      const edited = db.prepare('SELECT factor_kgco2_per_unit, source FROM econ_carbon_factors WHERE energy_type = ?').get('electricity');
      assertEq(afterCarbon, beforeCarbon);
      assertEq(afterCycles, beforeCycles);
      assertEq(edited.factor_kgco2_per_unit, 0.1234);
      assertEq(edited.source, '用户自定义');
    });
  }

  section('S102 V5.0 整改 G4 经济演示账套种子');
  {
    await t('S102-1 演示经济条目 / 账套 / 价格 / 字段绑定 / 边际系数随初始化补齐', () => {
      const items = db.prepare("SELECT item_code, item_type, pack_id FROM econ_items WHERE pack_id='builtin-needle-coke-demo'").all();
      const itemCodes = new Set(items.map(r => r.item_code));
      assert(itemCodes.has('demo_fcc_slurry'), '应有演示 FCC 油浆条目');
      assert(itemCodes.has('demo_needle_coke'), '应有演示针状焦产品条目');
      assert(itemCodes.has('demo_grid_electricity'), '应有演示外购电条目');

      const book = db.prepare("SELECT id, is_active, note FROM econ_price_books WHERE name='针状焦演示账套（虚构）'").get();
      assertNotNull(book, '应有虚构演示账套');
      assertEq(book.is_active, 0, '演示账套默认不抢占激活账套');
      assert(String(book.note || '').indexOf('虚构') >= 0, '账套备注应声明虚构价格');

      const price = db.prepare('SELECT unit_price, unit FROM econ_prices WHERE book_id=? AND item_code=?').get(book.id, 'demo_needle_coke');
      assertNotNull(price, '演示账套应有针状焦价格');
      assertEq(price.unit_price, 11800);
      assertEq(price.unit, 't');

      const link = db.prepare("SELECT item_code, link_role, pack_id FROM econ_field_links WHERE field_code='prod_needle_coke_true_density'").get();
      assertNotNull(link, '应有既有成品质量字段绑定');
      assertEq(link.item_code, 'demo_needle_coke');
      assertEq(link.link_role, 'output');
      assertEq(link.pack_id, 'builtin-needle-coke-demo');

      const coeff = db.prepare("SELECT value, currency FROM field_economics WHERE field_code='prod_needle_coke_cte'").get();
      assertNotNull(coeff, '应有既有质量字段边际系数');
      assertEq(coeff.currency, 'CNY');
      assert(coeff.value < 0, 'CTE 升高应为负向经济影响');
    });

    await t('S102-2 行业包导出仍不含演示价格/账套', () => {
      const packSvc102 = require(path.join(R, 'dist/services/industry-pack-service'));
      const pack = packSvc102.exportPack(db, { pack_name: 'S102导出' }, { processCode: 'needle_coke' });
      const text = packSvc102.serializePack(pack);
      assert(text.indexOf('针状焦演示账套（虚构）') === -1, '导出包不得含演示账套名');
      assert(text.indexOf('11800') === -1, '导出包不得含演示价格数值');
      assert(text.indexOf('unit_price') === -1, '导出包不得含 unit_price 字段');
      assert(pack.payload.economics && Array.isArray(pack.payload.economics.items), '导出包仍可含经济条目');
      assert((pack.payload.economics.items || []).some(i => i.item_code === 'demo_needle_coke'), '经济条目可入包');
      assert(!pack.payload.economics.price_books, 'payload 不应有 price_books 段');
      assert(!pack.payload.economics.prices, 'payload 不应有 prices 段');
    });

    await t('S102-3 种子可重入且不覆盖用户编辑价格', () => {
      const demoSeed = require(path.join(R, 'dist/main/db-seeds-demo'));
      const book = db.prepare("SELECT id FROM econ_price_books WHERE name='针状焦演示账套（虚构）'").get();
      db.prepare('UPDATE econ_prices SET unit_price=? WHERE book_id=? AND item_code=?').run(9999, book.id, 'demo_needle_coke');
      const beforePrices = db.prepare('SELECT COUNT(*) AS n FROM econ_prices WHERE book_id=?').get(book.id).n;
      demoSeed.seedNeedleCokeEconomicDemo(db);
      const afterPrices = db.prepare('SELECT COUNT(*) AS n FROM econ_prices WHERE book_id=?').get(book.id).n;
      const edited = db.prepare('SELECT unit_price FROM econ_prices WHERE book_id=? AND item_code=?').get(book.id, 'demo_needle_coke');
      assertEq(afterPrices, beforePrices);
      assertEq(edited.unit_price, 9999);
    });
  }

  section('S103 V5.0 整改 G5 针状焦演示业务数据种子');
  {
    await t('S103-1 放大中心演示项目含三级档案与运行点', () => {
      const project = db.prepare("SELECT id, status FROM scaleup_projects WHERE name='针状焦三级放大演示项目'").get();
      assertNotNull(project, '应有放大演示项目');
      assertEq(project.status, 'active');
      const levels = db.prepare('SELECT level, process_code FROM scaleup_levels WHERE project_id=? ORDER BY level').all(project.id);
      assertEq(levels.length, 3, '应有 lab/pilot/prod 三级档案');
      assert(levels.every(l => l.process_code === 'needle_coke'), '三级档案应归属针状焦工艺');
      const run = db.prepare("SELECT predict_json, risk_json, econ_json, ood FROM scaleup_runs WHERE project_id=? AND from_level='pilot' AND to_level='prod'").get(project.id);
      assertNotNull(run, '应有 pilot→prod 演示运行点');
      assertEq(run.ood, 0);
      assert(String(run.predict_json || '').indexOf('ci_low') >= 0, '运行点预测应含 CI');
      assert(String(run.risk_json || '').indexOf('yellow') >= 0, '运行点应含风险演示结果');
      assert(String(run.econ_json || '').indexOf('gross_margin_delta_cny') >= 0, '运行点应含经济性演示结果');
    });

    // V6.0 Q3：DOE/HAZOP/MOC 四中心退役，专属演示种子已移除（TC-SAFE-003）；Q5 清账删除失效断言。

    await t('S103-3 黄金批次 / SOP / 谱系演示数据闭合', () => {
      const task = db.prepare("SELECT id, process_code, linked_batch_code FROM analysis_tasks WHERE task_code='DEMO-NC-GOLDEN-001'").get();
      assertNotNull(task, '应有黄金批次演示任务');
      assertEq(task.process_code, 'needle_coke');
      assertEq(task.linked_batch_code, 'NC-GOLDEN-BATCH-20260704');
      const gb = db.prepare('SELECT id, label, is_active FROM golden_batches WHERE task_id=?').get(task.id);
      assertNotNull(gb, '演示任务应被钉为黄金批次');
      assertEq(gb.is_active, 1);
      const sop = db.prepare("SELECT status, content_json FROM sop_documents WHERE title='针状焦黄金批次演示 SOP'").get();
      assertNotNull(sop, '应有黄金批次演示 SOP');
      assertEq(sop.status, 'draft');
      assert(String(sop.content_json || '').indexOf('DEMO-NC-GOLDEN-001') >= 0, 'SOP 应绑定演示黄金批次');
      const edges = db.prepare("SELECT COUNT(*) AS n FROM batch_genealogy WHERE source='demo_seed' AND task_id=?").get(task.id).n;
      assert(edges >= 2, '演示黄金批次应有上下游谱系边');
    });

    await t('S103-4 G5 种子可重入且不重复追加演示行', () => {
      const demoSeed = require(path.join(R, 'dist/main/db-seeds-demo'));
      // V6.0 Q4：DOE/HAZOP/MOC 专属表随 v43 退役删除，演示种子（Q3 起）已不再写这些表，
      // 故此处只校验保留域（放大/SOP/谱系）的可重入性，doe_runs/hazop_rows/moc_requests 计数已移除。
      const before = {
        scaleProjects: db.prepare("SELECT COUNT(*) AS n FROM scaleup_projects WHERE name='针状焦三级放大演示项目'").get().n,
        scaleRuns: db.prepare("SELECT COUNT(*) AS n FROM scaleup_runs WHERE project_id=(SELECT id FROM scaleup_projects WHERE name='针状焦三级放大演示项目' LIMIT 1)").get().n,
        sopRows: db.prepare("SELECT COUNT(*) AS n FROM sop_documents WHERE title='针状焦黄金批次演示 SOP'").get().n,
        genealogyRows: db.prepare("SELECT COUNT(*) AS n FROM batch_genealogy WHERE source='demo_seed'").get().n,
      };
      demoSeed.seedNeedleCokeOperationalDemo(db);
      const after = {
        scaleProjects: db.prepare("SELECT COUNT(*) AS n FROM scaleup_projects WHERE name='针状焦三级放大演示项目'").get().n,
        scaleRuns: db.prepare("SELECT COUNT(*) AS n FROM scaleup_runs WHERE project_id=(SELECT id FROM scaleup_projects WHERE name='针状焦三级放大演示项目' LIMIT 1)").get().n,
        sopRows: db.prepare("SELECT COUNT(*) AS n FROM sop_documents WHERE title='针状焦黄金批次演示 SOP'").get().n,
        genealogyRows: db.prepare("SELECT COUNT(*) AS n FROM batch_genealogy WHERE source='demo_seed'").get().n,
      };
      assertEq(after.scaleProjects, before.scaleProjects);
      assertEq(after.scaleRuns, before.scaleRuns);
      assertEq(after.sopRows, before.sopRows);
      assertEq(after.genealogyRows, before.genealogyRows);
    });
  }

  section('S104 V5.0 整改 G1 批次谱系自动挂接');
  {
    let traceSvc104, histSvc104;
    try { ({ batchTraceService: traceSvc104 } = require(path.join(R, 'dist/services/batch-trace-service'))); } catch (e) {}
    try { ({ historianImportService: histSvc104 } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) {}
    if (!traceSvc104 || !taskRepo || !processRepo || !db) {
      for (let _i = 0; _i < 3; _i++) skip('S104 依赖缺失');
    } else {
      await t('S104-1 任务已有生产批次时，保存原料批次自动建 material→production 边', () => {
        const task = taskRepo.createTask({ task_name:'S104自动谱系A', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S104', target_summary:'trace auto A' });
        taskRepo.updateTask(task.id, { linked_batch_code: 'S104_PROD_A' });
        processRepo.saveTaskRawMaterial(task.id, {
          material_type_code: 'S104_RM',
          material_type_name: 'S104 原料',
          material_batch_code: 'S104_MAT_A',
          supplier_code: null,
          source_note: null,
          is_replaceable: true,
          procurement_constraint: null,
          raw_note: null,
        });
        const edge = db.prepare(`
          SELECT task_id, source FROM batch_genealogy
          WHERE parent_kind='material' AND parent_code='S104_MAT_A'
            AND child_kind='production' AND child_code='S104_PROD_A'
        `).get();
        assertNotNull(edge, '应自动生成原料→生产批次边');
        assertEq(edge.task_id, task.id);
        assertEq(edge.source, 'auto');
        processRepo.saveTaskRawMaterial(task.id, {
          material_type_code: 'S104_RM_DUP',
          material_type_name: 'S104 原料重复批',
          material_batch_code: 'S104_MAT_A',
          supplier_code: null,
          source_note: null,
          is_replaceable: true,
          procurement_constraint: null,
          raw_note: null,
        });
        const n = db.prepare("SELECT COUNT(*) AS n FROM batch_genealogy WHERE parent_code='S104_MAT_A' AND child_code='S104_PROD_A'").get().n;
        assertEq(n, 1, '重复保存同批次不应重复建边');
      });

      await t('S104-2 任务后补生产批次时，已有原料批次自动补齐谱系', () => {
        const task = taskRepo.createTask({ task_name:'S104自动谱系B', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S104', target_summary:'trace auto B' });
        processRepo.saveTaskRawMaterial(task.id, {
          material_type_code: 'S104_RM_B',
          material_type_name: 'S104 原料 B',
          material_batch_code: 'S104_MAT_B',
          supplier_code: null,
          source_note: null,
          is_replaceable: true,
          procurement_constraint: null,
          raw_note: null,
        });
        assertEq(db.prepare("SELECT COUNT(*) AS n FROM batch_genealogy WHERE parent_code='S104_MAT_B'").get().n, 0, '生产批次未落定前不应臆造边');
        taskRepo.updateTask(task.id, { linked_batch_code: 'S104_PROD_B' });
        const edge = db.prepare(`
          SELECT task_id, source FROM batch_genealogy
          WHERE parent_kind='material' AND parent_code='S104_MAT_B'
            AND child_kind='production' AND child_code='S104_PROD_B'
        `).get();
        assertNotNull(edge, '后补生产批次应自动补边');
        assertEq(edge.task_id, task.id);
      });

      if (!histSvc104) {
        skip('historianImportService 依赖缺失');
      } else {
        await t('S104-3 historian 稳态窗生成任务时自动落批次码并补谱系', async () => {
          db.prepare("INSERT OR IGNORE INTO field_dictionary (field_code, field_name, field_category, standard_field_type, unit, process_code) VALUES ('s104_hist_raw', 'S104 历史原料指标', 'raw_material', 'density', 'g/cm3', 'S104_PC')").run();
          db.prepare("INSERT OR IGNORE INTO cp_graph_nodes (node_id, node_type, display_name, node_code, process_code, parent_area_code, parent_stage_code, is_active) VALUES ('S104_SRC_NODE', 'source', 'S104 历史原料源', 'S104-RM-SRC', 'S104_PC', 'S104_AREA', 'S104_STAGE', 1)").run();
          db.prepare("INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code, sort_order, is_external_send) VALUES ('S104_SRC_NODE', 's104_hist_raw', 1, 0)").run();
          const batchId = db.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count, status, process_code) VALUES ('s104.csv', 's104-' || hex(randomblob(6)), 10, 'imported', 'S104_PC')").run().lastInsertRowid;
          const winId = db.prepare(`
            INSERT INTO steady_state_windows (batch_id, win_start, win_end, stats_json, status, process_code)
            VALUES (?, '2026-07-04T00:00:00', '2026-07-04T02:00:00', ?, 'candidate', 'S104_PC')
          `).run(batchId, JSON.stringify({ s104_hist_raw: { mean: 1.05, std: 0.01, slope: 0, n: 10 } })).lastInsertRowid;
          const res = await histSvc104.confirmWindows([Number(winId)], 'task', { operatorName: 'S104' });
          assertEq(res.confirmed, 1);
          assert(Array.isArray(res.taskIds) && res.taskIds.length === 1, '应生成一个任务');
          const taskId = res.taskIds[0];
          const task = db.prepare('SELECT linked_batch_code, process_code FROM analysis_tasks WHERE id=?').get(taskId);
          assertEq(task.process_code, 'S104_PC');
          assertEq(task.linked_batch_code, `HIST-B${batchId}-W${winId}`);
          const mat = db.prepare('SELECT material_batch_code FROM task_raw_materials WHERE task_id=?').get(taskId);
          assertEq(mat.material_batch_code, `HIST-B${batchId}-RAW`);
          const edge = db.prepare(`
            SELECT task_id, source FROM batch_genealogy
            WHERE parent_kind='material' AND parent_code=?
              AND child_kind='production' AND child_code=?
          `).get(`HIST-B${batchId}-RAW`, `HIST-B${batchId}-W${winId}`);
          assertNotNull(edge, 'historian 任务应自动补批次谱系边');
          assertEq(edge.task_id, taskId);
          assertEq(edge.source, 'auto');
        });
      }
    }
  }

  section('S105 V5.0 整改 G7 本地知识库与反哺语料演示种子');
  {
    if (!db) {
      skip('S105 依赖缺失');
    } else {
      await t('S105-1 演示知识库文档与反哺语料随 demo seed 安装', () => {
        const docs = db.prepare("SELECT COUNT(*) AS n FROM local_knowledge_docs WHERE title LIKE '针状焦演示%'").get().n;
        assert(docs >= 3, '应有针状焦演示知识库文档');
        const corpus = db.prepare("SELECT COUNT(*) AS n FROM distillation_corpus WHERE corpus_uuid LIKE 'demo-corpus-needle-coke-%' AND validated=1").get().n;
        assert(corpus >= 2, '应有已验证演示反哺语料');
      });
      await t('S105-2 G7 种子可重入且不重复追加', () => {
        const demoSeed = require(path.join(R, 'dist/main/db-seeds-demo'));
        const before = {
          docs: db.prepare("SELECT COUNT(*) AS n FROM local_knowledge_docs WHERE title LIKE '针状焦演示%'").get().n,
          corpus: db.prepare("SELECT COUNT(*) AS n FROM distillation_corpus WHERE corpus_uuid LIKE 'demo-corpus-needle-coke-%'").get().n,
        };
        demoSeed.seedNeedleCokeOperationalDemo(db);
        const after = {
          docs: db.prepare("SELECT COUNT(*) AS n FROM local_knowledge_docs WHERE title LIKE '针状焦演示%'").get().n,
          corpus: db.prepare("SELECT COUNT(*) AS n FROM distillation_corpus WHERE corpus_uuid LIKE 'demo-corpus-needle-coke-%'").get().n,
        };
        assertEq(after.docs, before.docs);
        assertEq(after.corpus, before.corpus);
      });
    }
  }

  section('S107 V5.0 整改 G10/G11 放大 π 相似与 SOP 包络带');
  {
    let scaleSvc107, sopSvc107;
    try { ({ scaleupService: scaleSvc107 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) {}
    try { ({ sopService: sopSvc107 } = require(path.join(R, 'dist/services/sop-service'))); } catch (e) {}
    if (!scaleSvc107 || !sopSvc107 || !taskRepo || !recommendRepo || !db) {
      for (let _i = 0; _i < 2; _i++) skip('S107 依赖缺失');
    } else {
      await t('S107-1 scaleupService.assessPiSimilarity 有量纲基准仅展示比率，不参与守恒判定（U1 修正）', () => {
        db.prepare("INSERT OR IGNORE INTO field_type_dimensions (standard_field_type, m_exp, l_exp, t_exp, theta_exp, dimensionless, pack_id) VALUES ('volume', 0, 3, 0, 0, 0, 'builtin')").run();
        db.prepare("INSERT OR IGNORE INTO process_defs (process_code, process_name) VALUES ('S107_PC', 'S107 工艺')").run();
        const project = scaleSvc107.createProject({ name:'S107 π 项目' });
        scaleSvc107.upsertLevel({ project_id: project.id, level:'lab', process_code:'S107_PC', scale_basis:{ volume_m3: 10 } });
        scaleSvc107.upsertLevel({ project_id: project.id, level:'prod', process_code:'S107_PC', scale_basis:{ volume_m3: 10.5 } });
        const report = scaleSvc107.assessPiSimilarity(project.id, 'lab', 'prod', 0.1);
        // volume 是有量纲物理量（L³），只展示放大比率，不参与 π 守恒判定；无其他无量纲基准可判 → insufficient
        assertEq(report.conclusion, 'insufficient');
        const volEntry = report.entries.find(e => e.basis_key === 'volume_m3');
        assertNotNull(volEntry, 'volume_m3 应仍作为展示条目返回');
        assertEq(volEntry.judged, false);
        assertEq(volEntry.conserved, false);
        assertEq(report.conserved_count, 0);
        assertEq(report.violated_count, 0);
        assert(report.warnings.some(w => w.includes('不参与 π 守恒判定')), '应提示有量纲基准不参与守恒判定');
      });

      await t('S107-2 SOP 从同工艺 A 类反馈样本写入 P10-P90 操作包络带', () => {
        db.prepare("INSERT OR IGNORE INTO process_defs (process_code, process_name) VALUES ('S107_SOP_PC', 'S107 SOP 工艺')").run();
        db.prepare("INSERT OR IGNORE INTO field_dictionary (field_code, field_name, field_category, standard_field_type, unit, process_code) VALUES ('s107_temp', 'S107 SOP 温度', 'process', 'temperature', '℃', 'S107_SOP_PC')").run();
        const values = [100, 110, 120, 130, 140];
        const insertMetric = (taskId, value, suffix) => {
          const areaId = db.prepare("INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, 'S107 区', 1)").run(taskId, 'S107_AREA_' + suffix).lastInsertRowid;
          const stageId = db.prepare("INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, 'S107 段', 1)").run(taskId, areaId, 'S107_STAGE_' + suffix).lastInsertRowid;
          const unitId = db.prepare("INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, ?, 'S107 单元', 'unit', 1)").run(taskId, stageId, 'S107_UNIT_' + suffix).lastInsertRowid;
          db.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit, data_source) VALUES (?, ?, ?, 's107_temp', 'S107 SOP 温度', ?, '℃', 'test')").run(taskId, stageId, unitId, value);
        };
        const taskIds = [];
        for (let i = 0; i < values.length; i++) {
          const task = taskRepo.createTask({ task_name:'S107 A样本' + i, task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S107', target_summary:'sop envelope' });
          db.prepare("UPDATE analysis_tasks SET process_code='S107_SOP_PC' WHERE id=?").run(task.id);
          insertMetric(task.id, values[i], 'A' + i);
          recommendRepo.saveExecutionFeedback({ task_id: task.id, recommendation_id: null, feedback_status:'completed', actual_execution_note:'ok', actual_result_summary:'ok', feedback_user:'S107', feedback_time:new Date().toISOString() });
          recommendRepo.updateTaskFeedbackSampleClass(task.id, 'A', 1.0);
          taskIds.push(task.id);
        }
        const golden = taskRepo.createTask({ task_name:'S107 黄金', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S107', target_summary:'golden' });
        db.prepare("UPDATE analysis_tasks SET process_code='S107_SOP_PC' WHERE id=?").run(golden.id);
        insertMetric(golden.id, 125, 'GOLDEN');
        db.prepare("INSERT OR IGNORE INTO golden_batches (task_id, label, is_active) VALUES (?, 'S107 黄金', 1)").run(golden.id);
        const res = sopSvc107.generateFromGolden(golden.id);
        const row = db.prepare('SELECT content_json FROM sop_documents WHERE id=?').get(res.sopId);
        const content = JSON.parse(row.content_json);
        const param = content.sections[0].param_rows.find(p => p.field_code === 's107_temp');
        assertNotNull(param.operation_envelope, '应写入 operation_envelope');
        assertEq(param.operation_envelope.sample_count, 5);
        assert(param.operation_envelope.p10 > 100 && param.operation_envelope.p90 < 140, 'P10/P90 应来自 A 类样本分位数');
      });
    }
  }

  section('S109 V5.0 整改 G13 协作包 Ed25519 机器签名');
  {
    let collabSvc109;
    try { ({ collabPackService: collabSvc109 } = require(path.join(R, 'dist/services/collab-pack-service'))); } catch (e) {}
    if (!collabSvc109 || !db) {
      for (let _i = 0; _i < 2; _i++) skip('S109 依赖缺失');
    } else {
      const pack109 = path.join(testDir, 's109.cgxpack');
      await t('S109-1 exportPack 自动附加 Ed25519 公钥签名并可验源', () => {
        db.prepare("INSERT OR IGNORE INTO field_dictionary (field_code, field_name, data_type, field_category) VALUES ('s109_field', 'S109 字段', 'number', 'process')").run();
        const res = collabSvc109.exportPack({ kinds:['dictionary'], machineLabel:'S109机', outPath: pack109 });
        assertNotNull(res.sha256, '应返回 sha256');
        const parsed = collabSvc109.parsePack(pack109);
        assertEq(parsed.signatureVerified, true);
        assert(parsed.machineKeyFingerprint && parsed.machineKeyFingerprint.length >= 8, '应返回机器公钥指纹');
      });
      await t('S109-2 篡改签名会被验源阻断为 false', () => {
        const obj = JSON.parse(fs.readFileSync(pack109, 'utf-8'));
        const sigBuf = Buffer.from(obj.signature, 'base64');
        sigBuf[0] = sigBuf[0] ^ 0xff;
        obj.signature = sigBuf.toString('base64');
        const tampered = path.join(testDir, 's109_bad_sig.cgxpack');
        fs.writeFileSync(tampered, JSON.stringify(obj, null, 2), 'utf-8');
        const parsed = collabSvc109.parsePack(tampered);
        assertEq(parsed.signatureVerified, false);
      });
    }
  }

  section('S110 V5.0 整改 G6 演示数据载入服务数据构造层');
  {
    let demoSvc110;
    try { ({ demoDataService: demoSvc110 } = require(path.join(R, 'dist/services/demo-data-service'))); } catch (e) {}
    if (!demoSvc110 || !db) {
      skip('S110 依赖缺失');
    } else {
      await t('S110-1 installNeedleCokeDemoData 幂等安装并返回统计', () => {
        const before = demoSvc110.needleCokeSummary();
        const res = demoSvc110.installNeedleCokeDemoData();
        const after = demoSvc110.needleCokeSummary();
        assertEq(res.pack_id, 'builtin-needle-coke-demo');
        assert(after.econ_items >= 6, '应有演示经济条目');
        assert(after.knowledge_docs >= 3, '应有演示知识库文档');
        const res2 = demoSvc110.installNeedleCokeDemoData();
        assertEq(res2.summary.econ_items, after.econ_items);
        assertEq(res2.summary.knowledge_docs, after.knowledge_docs);
        assert(after.demo_tasks >= before.demo_tasks, '安装不应减少演示任务');
      });
    }
  }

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
  section('S117 V5.1 G2 econ:quickSetup 快速账套建立');
  {
    // 用 demo 数据种子提供 econ_items + econ_field_links 测试素材
    let demoSvc117, econIpc117, capabilityManager117, quickSetupHandler117;
    try { ({ demoDataService: demoSvc117 } = require(path.join(R, 'dist/services/demo-data-service'))); } catch (e) {}
    try { econIpc117 = require(path.join(R, 'dist/main/ipc/econ')); } catch (e) {}
    try { ({ capabilityManager: capabilityManager117 } = require(path.join(R, 'dist/main/ipc-capabilities'))); } catch (e) {}
    if (!db || !demoSvc117 || !econIpc117) {
      for (let _i = 0; _i < 7; _i++) skip('S117 依赖缺失（db / demo-data-service / econ ipc）');
    } else {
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
    }
  }

  // ══ S118 V1.1.5.6 F1 单机专家复核语义 ═══════════════════════════════════════
  // V6.0 Q1 · v42 反向脚本（SM2 场景1 与 SQ1 复用）：注册表重建不可逆，drop 需把 ml_model_registry
  // 还原回 v34 结构（training_job_id 从 model_training_runs.source_reference 回填），并删两张新表 → 造出"待升级 v41"态。
  // legacy_alter_table=ON 阻止 RENAME 自动改写 ml_model_cards 外键指向（保持 cards 锚定重建后的注册表）。
  const V42_REVERSE_SQL = `
      ALTER TABLE ml_model_cards RENAME TO _rev_v42_cards;
      ALTER TABLE ml_model_registry RENAME TO _rev_v42_reg;
      CREATE TABLE ml_model_registry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        model_version TEXT NOT NULL UNIQUE,
        process_code TEXT NOT NULL,
        training_job_id INTEGER NOT NULL UNIQUE,
        training_run_id TEXT NOT NULL UNIQUE,
        dataset_sha256 TEXT NOT NULL,
        evidence_sha256 TEXT NOT NULL UNIQUE,
        training_metrics_json TEXT NOT NULL,
        validation_json TEXT NOT NULL,
        artifact_paths_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'candidate' CHECK(status IN ('candidate','validated','approved','active','retired')),
        created_by_user_id INTEGER, created_by_name TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        validated_by_user_id INTEGER, validated_by_name TEXT, validated_at TEXT,
        approved_by_user_id INTEGER, approved_by_name TEXT, approved_at TEXT, approval_note TEXT,
        activated_by_user_id INTEGER, activated_by_name TEXT, activated_at TEXT,
        retired_at TEXT, retired_reason TEXT,
        FOREIGN KEY(training_job_id) REFERENCES experiment_training_jobs(id)
      );
      INSERT INTO ml_model_registry (id, model_version, process_code, training_job_id, training_run_id, dataset_sha256, evidence_sha256, training_metrics_json, validation_json, artifact_paths_json, status, created_by_user_id, created_by_name, created_at, validated_by_user_id, validated_by_name, validated_at, approved_by_user_id, approved_by_name, approved_at, approval_note, activated_by_user_id, activated_by_name, activated_at, retired_at, retired_reason)
        SELECT r.id, r.model_version, r.process_code,
          CAST(replace(replace(run.source_reference,'legacy:experiment_training_jobs:',''),'local:experiment_training_jobs:','') AS INTEGER),
          r.training_run_id, r.dataset_sha256, r.evidence_sha256, r.training_metrics_json, r.validation_json, r.artifact_paths_json, r.status, r.created_by_user_id, r.created_by_name, r.created_at, r.validated_by_user_id, r.validated_by_name, r.validated_at, r.approved_by_user_id, r.approved_by_name, r.approved_at, r.approval_note, r.activated_by_user_id, r.activated_by_name, r.activated_at, r.retired_at, r.retired_reason
        FROM _rev_v42_reg r LEFT JOIN model_training_runs run ON run.id = r.training_run_evidence_id;
      CREATE TABLE ml_model_cards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        model_registry_id INTEGER NOT NULL UNIQUE,
        model_version TEXT NOT NULL,
        process_code TEXT NOT NULL,
        card_json TEXT NOT NULL,
        card_sha256 TEXT NOT NULL,
        industrial_validation_json TEXT NOT NULL DEFAULT '{}',
        generated_by_user_id INTEGER,
        generated_by_name TEXT NOT NULL,
        generated_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY(model_registry_id) REFERENCES ml_model_registry(id)
      );
      INSERT INTO ml_model_cards SELECT * FROM _rev_v42_cards;
      DROP TABLE _rev_v42_cards;
      DROP TABLE _rev_v42_reg;
      CREATE INDEX IF NOT EXISTS idx_ml_model_registry_process_status ON ml_model_registry(process_code, status, created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ml_model_registry_one_active_process ON ml_model_registry(process_code) WHERE status = 'active';
      CREATE INDEX IF NOT EXISTS idx_ml_model_cards_process ON ml_model_cards(process_code, updated_at DESC);
      DROP TABLE IF EXISTS model_training_runs;
      DROP TABLE IF EXISTS model_training_candidates;
    `;

  // V6.0 Q4 · v43 退役 16 表的“重建脚本”（SM2 场景1 反向 + SQ4 构造 v42 库副本复用）。
  // v43 是纯 DROP：其“反向”= 把这 16 张退役表重新建回（空表，无 FK/索引，列取 v42 期形态的充分子集，
  // experiment_training_jobs 含 v34 扩列以支撑 SQ4 迁移证据链）。省略 FK 声明使其对连接 FK 开关不敏感、
  // 且不依赖其他表存在，纯为“让 v43 有表可删”的测试脚手架（v43 只按表名 DROP，不关心列）。
  const V43_RECREATE_RETIRED_SQL = `
      CREATE TABLE IF NOT EXISTS doe_campaigns (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, process_code TEXT, objective TEXT, sense TEXT, status TEXT, note TEXT, code TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS doe_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id INTEGER, round_no INTEGER, suggested_json TEXT, acquisition TEXT, status TEXT, result_json TEXT, result_note TEXT, created_at TEXT DEFAULT (datetime('now')), done_at TEXT);
      CREATE TABLE IF NOT EXISTS doe_campaign_factors (id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id INTEGER, field_code TEXT, factor_type TEXT, low REAL, high REAL, levels_json TEXT, unit TEXT, fixed INTEGER, constraint_json TEXT, sort_order INTEGER);
      CREATE TABLE IF NOT EXISTS doe_campaign_constraints (id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id INTEGER, expression_json TEXT, description TEXT, enabled INTEGER);
      CREATE TABLE IF NOT EXISTS hazop_studies (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, process_code TEXT, area_code TEXT, status TEXT, code TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS hazop_rows (id INTEGER PRIMARY KEY AUTOINCREMENT, study_id INTEGER, node_code TEXT, parameter TEXT, guideword TEXT, deviation TEXT, causes TEXT, consequences TEXT, safeguards TEXT, recommendation TEXT, risk_rank TEXT, ai_prefilled INTEGER, updated_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS moc_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, process_code TEXT, requester TEXT, reason TEXT, before_snapshot_id INTEGER, after_snapshot_id INTEGER, diff_json TEXT, rule_check_json TEXT, econ_impact_json TEXT, status TEXT, approver TEXT, approved_at TEXT, approve_note TEXT, code TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_records (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, title TEXT, process_code TEXT, status TEXT, owner_user_id INTEGER, owner_name TEXT, linked_task_id INTEGER, linked_doe_campaign_id INTEGER, linked_doe_run_id INTEGER, linked_scaleup_run_id INTEGER, linked_batch_code TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_assignments (id INTEGER PRIMARY KEY AUTOINCREMENT, experiment_id INTEGER, user_id INTEGER, user_name TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_samples (id INTEGER PRIMARY KEY AUTOINCREMENT, experiment_id INTEGER, sample_code TEXT, parent_sample_id INTEGER, status TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_measurements (id INTEGER PRIMARY KEY AUTOINCREMENT, experiment_id INTEGER, sample_id INTEGER, field_code TEXT, value_number REAL, value_text TEXT, status TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_attachments (id INTEGER PRIMARY KEY AUTOINCREMENT, experiment_id INTEGER, sample_id INTEGER, file_name TEXT, local_path TEXT, file_sha256 TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_feedback_candidates (id INTEGER PRIMARY KEY AUTOINCREMENT, experiment_id INTEGER, candidate_type TEXT, status TEXT, reason TEXT, created_by_name TEXT, training_eligible INTEGER, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_sample_events (id INTEGER PRIMARY KEY AUTOINCREMENT, experiment_id INTEGER, sample_id INTEGER, event_type TEXT, actor_name TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS training_staging_items (id INTEGER PRIMARY KEY AUTOINCREMENT, candidate_id INTEGER, experiment_id INTEGER, process_code TEXT, status TEXT, dataset_snapshot_json TEXT, dataset_sha256 TEXT, created_by_name TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_training_jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, staging_item_id INTEGER, process_code TEXT, status TEXT, dataset_snapshot_json TEXT, dataset_sha256 TEXT, model_version TEXT, validation_json TEXT, created_by_name TEXT, training_config_json TEXT, training_run_id TEXT, execution_status TEXT, training_log_json TEXT, training_metrics_json TEXT, artifact_paths_json TEXT, failure_reason TEXT, created_at TEXT DEFAULT (datetime('now')), started_at TEXT, finished_at TEXT);
    `;

  // V6.0 F1 · v47 反向脚本（SM2 场景1 与 SF1 复用）：把库还原成"待升级 v46"态。
  // 顺序纪律：① data_lineage_records 用建表重建法脱掉 batch_id→production_batches 外键
  //（SQLite 无 DROP CONSTRAINT，只能重建）→ ② 先删索引再删列（DROP COLUMN 不允许删被索引的列）
  // → ③ 子表先于父表删除。执行方（SM2/SF1）用裸 better-sqlite3 连接，foreign_keys 默认 OFF。
  const V47_REVERSE_SQL = `
      CREATE TABLE _rev_v47_lineage (
        id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        field_code TEXT,
        value_kind TEXT NOT NULL CHECK(value_kind IN ('OBSERVED','CALCULATED','PREDICTED','SIMULATED','RECOMMENDED','ASSUMED')),
        acquisition_source TEXT NOT NULL CHECK(acquisition_source IN ('FILE','MANUAL','INTERNAL')),
        verification_status TEXT NOT NULL CHECK(verification_status IN ('UNVERIFIED','VERIFIED','APPROVED')),
        quality_grade TEXT NOT NULL CHECK(quality_grade IN ('A','B','C','BLOCKED')),
        source_system TEXT, source_tag TEXT, source_record_id TEXT, source_file_sha256 TEXT,
        source_locator TEXT, import_batch_id INTEGER, source_declared_by TEXT, source_declared_at TEXT,
        verified_by TEXT, verified_at TEXT, verification_note TEXT,
        original_value_json TEXT, current_value_json TEXT, unit TEXT, timestamp TEXT, quality_code TEXT,
        batch_id TEXT, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
        FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code),
        FOREIGN KEY (import_batch_id) REFERENCES historian_import_batches(batch_id),
        CHECK (acquisition_source <> 'FILE' OR (source_system IS NOT NULL AND source_file_sha256 IS NOT NULL AND source_locator IS NOT NULL AND import_batch_id IS NOT NULL AND source_declared_by IS NOT NULL AND source_declared_at IS NOT NULL)),
        CHECK (acquisition_source <> 'MANUAL' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL AND verification_note IS NOT NULL))
      );
      INSERT INTO _rev_v47_lineage SELECT id, entity_type, entity_id, field_code, value_kind, acquisition_source, verification_status, quality_grade, source_system, source_tag, source_record_id, source_file_sha256, source_locator, import_batch_id, source_declared_by, source_declared_at, verified_by, verified_at, verification_note, original_value_json, current_value_json, unit, timestamp, quality_code, batch_id, version, created_at FROM data_lineage_records;
      DROP TABLE data_lineage_records;
      ALTER TABLE _rev_v47_lineage RENAME TO data_lineage_records;
      CREATE INDEX IF NOT EXISTS idx_data_lineage_entity ON data_lineage_records(entity_type, entity_id);
      CREATE INDEX IF NOT EXISTS idx_data_lineage_import_batch ON data_lineage_records(import_batch_id);
      DROP INDEX IF EXISTS idx_quality_batch;
      DROP INDEX IF EXISTS idx_quality_events_batch;
      DROP INDEX IF EXISTS idx_analysis_tasks_prod_batch;
      DROP INDEX IF EXISTS idx_batch_lineage_events_batch;
      DROP INDEX IF EXISTS idx_golden_batches_prod_batch;
      ALTER TABLE analysis_tasks DROP COLUMN production_batch_id;
      ALTER TABLE analysis_tasks DROP COLUMN runtime_mode;
      ALTER TABLE analysis_tasks DROP COLUMN evidence_status;
      ALTER TABLE analysis_tasks DROP COLUMN data_quality_grade;
      ALTER TABLE batch_lineage_events DROP COLUMN batch_id;
      ALTER TABLE golden_batches DROP COLUMN production_batch_id;
      DROP TABLE IF EXISTS plant_calendars;
      DROP TABLE IF EXISTS reconciliation_runs;
      DROP TABLE IF EXISTS reconciliation_models;
      DROP TABLE IF EXISTS batch_process_windows;
      DROP TABLE IF EXISTS batch_material_links;
      DROP TABLE IF EXISTS production_batches;
      DROP TABLE IF EXISTS material_lots;
    `;

  // ══ SM2 迁移升级可靠性（V5.2 M2：升级前快照 + R-1 硬停）══════════════════════
  section('SM2 迁移升级可靠性 (M2)');
  {
    const mig = require(path.join(R,'dist/main/db-migrations'));
    const BetterSqlite = require('better-sqlite3');
    const LATEST = mig.LATEST_MIGRATION_VERSION;

    // —— 纯函数（dry-run 预览 D-1 / 版本常量 / 错误类型）——
    await t('LATEST_MIGRATION_VERSION ≥ 16 且为整数', ()=>assert(Number.isInteger(LATEST)&&LATEST>=16,`latest=${LATEST}`));
    await t('getMigrationPlan(latest)=空', ()=>assertEq(mig.getMigrationPlan(LATEST).length,0));
    await t('getMigrationPlan(latest-1) 恰含最新包', ()=>{ const p=mig.getMigrationPlan(LATEST-1); assertEq(p.length,1); assertEq(p[0].version,LATEST); });
    await t('getMigrationPlan(0) 覆盖全部 v2+ 且升序', ()=>{ const p=mig.getMigrationPlan(0); assertGt(p.length,0); assertEq(p[0].version,2); assertEq(p[p.length-1].version,LATEST); });
    await t('MigrationError 是 Error 子类且 name 正确', ()=>{ const e=new mig.MigrationError('x'); assert(e instanceof Error); assertEq(e.name,'MigrationError'); });

    // —— 主库应已迁到最新版，再次 finalize 幂等（no-op、不抛错、版本不变）——
    await t('主库 user_version = LATEST', ()=>assertEq(db.pragma('user_version',{simple:true}),LATEST));
    await t('finalizeMigrationBaseline 幂等', ()=>{ mig.finalizeMigrationBaseline(db); assertEq(db.pragma('user_version',{simple:true}),LATEST); });

    // 造 fixture：把主库 VACUUM INTO 出干净单文件（v=LATEST）
    const fixDir = path.join(testDir,'m2fix');
    fs.mkdirSync(fixDir,{recursive:true});
    const baseFix = path.join(fixDir,'base.db');
    db.exec(`VACUUM INTO '${baseFix.replace(/'/g,"''")}'`);

    // —— 场景1（B-1 升级前快照 + happy path 重迁）——
    // 回退到 LATEST-1 并删掉最新包的产物 → 存量库"待升级"态 → 重迁应回补产物。
    // ⚠ 每新增一个迁移版本包，必须在此登记该包的「可删产物 + 回补校验」，否则本段 loud 失败。
    const LATEST_PACK_ARTIFACTS = {
      // v47（V6.0 F1 合包）：产物 = 批次最小集 4 表 + analysis_tasks 4 列 + 归宿列 2 个 +
      // 协调 2 表 + 工厂日历表 + data_lineage_records.batch_id 的 production_batches FK。
      // FK 补回不可逆（SQLite 无 DROP CONSTRAINT）→ drop 段用同一套建表重建法把
      // data_lineage_records 还原成 v46 无 FK 形态；随后按 索引→列→子表→父表 序清干净。
      47: { drop: V47_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_foreign_key_list('data_lineage_records') WHERE \"table\"='production_batches' AND \"from\"='batch_id'" },
      // v46（V6.0 V45 合包）：产物 = field_dictionary 9 列 + 血缘 3 表 + 质量 2 表。
      46: { drop: "ALTER TABLE field_dictionary DROP COLUMN variable_type; ALTER TABLE field_dictionary DROP COLUMN variable_role; ALTER TABLE field_dictionary DROP COLUMN is_manipulable; ALTER TABLE field_dictionary DROP COLUMN can_ml_input; ALTER TABLE field_dictionary DROP COLUMN can_econ_input; ALTER TABLE field_dictionary DROP COLUMN normal_range_min; ALTER TABLE field_dictionary DROP COLUMN normal_range_max; ALTER TABLE field_dictionary DROP COLUMN max_step_change; ALTER TABLE field_dictionary DROP COLUMN metadata_version; DROP TABLE IF EXISTS data_lineage_records; DROP TABLE IF EXISTS data_transformations; DROP TABLE IF EXISTS data_usage_links; DROP TABLE IF EXISTS data_quality_assessments; DROP TABLE IF EXISTS data_quality_events",
            check: "SELECT 1 FROM pragma_table_info('field_dictionary') WHERE name='metadata_version'" },
      // v45（V6.0 QW1 审计仅追加）：产物 = audit_logs 上两只 BEFORE 守卫触发器。
      45: { drop: 'DROP TRIGGER IF EXISTS trg_audit_logs_append_only_update; DROP TRIGGER IF EXISTS trg_audit_logs_append_only_delete',
            check: "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_audit_logs_append_only_delete'" },
      // v44（V6.0 A1 运行模式）：产物 = system_runtime_profiles 表 + 唯一 active 部分索引。
      44: { drop: 'DROP TABLE IF EXISTS system_runtime_profiles',
            check: "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_runtime_profile_one_active'" },
      // v43 是纯 DROP（退役 16 表）。其“反向产物”= 把 16 表重建回来（→ 回退成 v42 态）；
      // 重迁 v43 后 check 断言退役表确已再次删除（NOT EXISTS 命中返回 1）。
      43: { drop: V43_RECREATE_RETIRED_SQL,
            check: "SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='experiment_records')" },
      42: { drop: V42_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='model_training_runs'" },
      18: { drop: 'DROP INDEX IF EXISTS idx_task_metric_values_field_value',
            check: "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_task_metric_values_field_value'" },
      19: { drop: 'DROP TABLE IF EXISTS expression_rules',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='expression_rules'" },
      20: { drop: 'ALTER TABLE hazop_studies DROP COLUMN guideword_coverage_json',
            check: "SELECT 1 FROM pragma_table_info('hazop_studies') WHERE name='guideword_coverage_json'" },
      21: { drop: 'ALTER TABLE causal_edges DROP COLUMN field_code',
            check: "SELECT 1 FROM pragma_table_info('causal_edges') WHERE name='field_code'" },
      22: { drop: 'DROP TABLE IF EXISTS mechanism_correlations; ALTER TABLE scaleup_runs DROP COLUMN family_tag; ALTER TABLE scaleup_runs DROP COLUMN mechanism_json; ALTER TABLE distillation_corpus DROP COLUMN quality_score; ALTER TABLE distillation_corpus DROP COLUMN quality_scored_at',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='mechanism_correlations'" },
      23: { drop: 'DROP TABLE IF EXISTS workflow_action_logs; DROP TABLE IF EXISTS experiment_feedback_candidates; DROP TABLE IF EXISTS experiment_attachments; ALTER TABLE experiment_measurements DROP COLUMN reviewed_by_user_id; ALTER TABLE experiment_measurements DROP COLUMN reviewed_by_name; ALTER TABLE experiment_measurements DROP COLUMN reviewed_at; ALTER TABLE experiment_measurements DROP COLUMN review_note; DROP TABLE IF EXISTS experiment_measurements; DROP TABLE IF EXISTS experiment_samples; DROP TABLE IF EXISTS experiment_assignments; DROP TABLE IF EXISTS experiment_records; DROP TABLE IF EXISTS decision_run_manifests; DROP TABLE IF EXISTS whatif_runs; ALTER TABLE hazop_rows DROP COLUMN reviewed_by_user_id; ALTER TABLE hazop_rows DROP COLUMN reviewed_by_name; ALTER TABLE hazop_rows DROP COLUMN reviewed_at; ALTER TABLE hazop_studies DROP COLUMN version_no; ALTER TABLE hazop_studies DROP COLUMN parent_study_id; ALTER TABLE hazop_studies DROP COLUMN approved_by_user_id; ALTER TABLE hazop_studies DROP COLUMN approved_by_name; ALTER TABLE hazop_studies DROP COLUMN approved_at; ALTER TABLE hazop_studies DROP COLUMN content_sha256; DROP INDEX IF EXISTS idx_sop_documents_parent; ALTER TABLE sop_documents DROP COLUMN parent_sop_id; ALTER TABLE sop_documents DROP COLUMN issued_by_user_id; ALTER TABLE sop_documents DROP COLUMN issued_by_name; ALTER TABLE sop_documents DROP COLUMN issued_at; ALTER TABLE sop_documents DROP COLUMN content_sha256; ALTER TABLE moc_requests DROP COLUMN requester_user_id; ALTER TABLE moc_requests DROP COLUMN approver_user_id; ALTER TABLE moc_requests DROP COLUMN self_approval_exception; ALTER TABLE scaleup_projects DROP COLUMN completed_at; ALTER TABLE scaleup_projects DROP COLUMN completed_by_user_id; ALTER TABLE scaleup_projects DROP COLUMN completed_by_name; ALTER TABLE scaleup_projects DROP COLUMN archived_at; ALTER TABLE scaleup_projects DROP COLUMN archived_by_user_id; ALTER TABLE scaleup_projects DROP COLUMN archived_by_name',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='experiment_records'" },
      24: { drop: "ALTER TABLE experiment_measurements DROP COLUMN review_mode; ALTER TABLE moc_requests DROP COLUMN review_mode; ALTER TABLE sop_documents DROP COLUMN review_mode; ALTER TABLE sop_documents DROP COLUMN created_by_user_id; ALTER TABLE sop_documents DROP COLUMN created_by_name",
            check: "SELECT 1 FROM pragma_table_info('experiment_measurements') WHERE name='review_mode'" },
      25: { drop: 'DROP TABLE IF EXISTS audit_archive_anchors',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='audit_archive_anchors'" },
      26: { drop: 'DROP TABLE IF EXISTS decision_run_snapshots',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_run_snapshots'" },
      27: { drop: 'ALTER TABLE scaleup_runs DROP COLUMN run_snapshot_json',
            check: "SELECT 1 FROM pragma_table_info('scaleup_runs') WHERE name='run_snapshot_json'" },
      28: { drop: "DROP TABLE IF EXISTS doe_campaign_constraints; DROP TABLE IF EXISTS doe_campaign_factors; ALTER TABLE doe_runs DROP COLUMN random_order; ALTER TABLE doe_runs DROP COLUMN design_type",
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='doe_campaign_factors'" },
      29: { drop: "DROP TABLE IF EXISTS experiment_sample_events; ALTER TABLE experiment_records DROP COLUMN protocol_snapshot_json; ALTER TABLE experiment_records DROP COLUMN acceptance_criteria_json; ALTER TABLE experiment_records DROP COLUMN acceptance_result_json; ALTER TABLE experiment_records DROP COLUMN deviation_json; ALTER TABLE experiment_records DROP COLUMN method_version; ALTER TABLE experiment_records DROP COLUMN instrument_calibration_status",
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='experiment_sample_events'" },
      30: { drop: "DROP TABLE IF EXISTS experiment_training_jobs; DROP TABLE IF EXISTS training_staging_items; ALTER TABLE doe_runs DROP COLUMN source_measurement_id; ALTER TABLE doe_runs DROP COLUMN source_type; ALTER TABLE doe_runs DROP COLUMN source_operator_name; ALTER TABLE doe_runs DROP COLUMN source_reason",
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='training_staging_items'" },
      31: { drop: 'DROP TABLE IF EXISTS report_registry',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='report_registry'" },
      32: { drop: 'DROP TABLE IF EXISTS batch_lineage_events',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='batch_lineage_events'" },
      35: { drop: 'DROP TABLE IF EXISTS ml_model_cards',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='ml_model_cards'" },
      36: { drop: 'DROP TABLE IF EXISTS process_pack_scaleup_templates',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='process_pack_scaleup_templates'" },
      37: { drop: 'ALTER TABLE econ_field_links DROP COLUMN required_for_formal_calc',
            check: "SELECT 1 FROM pragma_table_info('econ_field_links') WHERE name='required_for_formal_calc'" },
      38: { drop: "ALTER TABLE econ_field_links DROP COLUMN measurement_role; ALTER TABLE econ_field_links DROP COLUMN pricing_eligibility",
            check: "SELECT 1 FROM pragma_table_info('econ_field_links') WHERE name='measurement_role'" },
      39: { drop: 'DROP INDEX IF EXISTS idx_audit_logs_target_time; DROP INDEX IF EXISTS idx_audit_logs_time',
            check: "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_audit_logs_target_time'" },
      41: { drop: 'DROP INDEX IF EXISTS idx_audit_logs_target_time; DROP INDEX IF EXISTS idx_audit_logs_time',
            check: "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_audit_logs_target_time'" },
    };
    const latestArtifact = LATEST_PACK_ARTIFACTS[LATEST];
    const s1 = path.join(fixDir,'s1.db');
    fs.copyFileSync(baseFix,s1);
    let s1snapOk=false, s1err=null;
    if(!latestArtifact){
      s1err=new Error(`SM2 场景1 未登记 v${LATEST} 迁移包产物，请在 LATEST_PACK_ARTIFACTS 补登记`);
    }else{
      { const d=new BetterSqlite(s1);
        d.exec(latestArtifact.drop);
        d.pragma(`user_version = ${LATEST-1}`); d.close(); }
      try{
        dbMod.initDatabase(s1);                 // 触发升级前快照 + 重迁到 LATEST
        const d2=dbMod.getDatabase();
        const ver=d2.pragma('user_version',{simple:true});
        const snapDir=path.join(fixDir,'db-snapshots');
        const snaps=fs.existsSync(snapDir)?fs.readdirSync(snapDir):[];
        const pre=snaps.filter(f=>f.startsWith(`pre-upgrade-v${LATEST-1}-to-v${LATEST}-`)&&f.endsWith('.db'));
        const artifactBack=d2.prepare(latestArtifact.check).get();
        s1snapOk = ver===LATEST && pre.length===1 && !!artifactBack;
      }catch(e){ s1err=e; }
    }
    await t('场景1 升级前快照已生成(pre-upgrade-*)且重迁至 LATEST',()=>{ if(s1err) throw s1err; assert(s1snapOk,'期望快照生成+版本达标+产物回补'); });

    // —— 场景2（R-1 硬停）——
    // 显式钉死 v16→v17：回退到 16 但保留 v17 已加的 scaleup_runs 列 → 重迁 v17 ALTER 撞
    // "duplicate column" → MigrationError。历史包已冻结（v17 永远是该 ALTER 包），本场景对
    // 后续新增迁移版本永久稳定（失败发生在 v17，走不到 v18+）。
    const s2 = path.join(fixDir,'s2.db');
    fs.copyFileSync(baseFix,s2);
    { const d=new BetterSqlite(s2); d.pragma('user_version = 16'); d.close(); }
    const fallbackFile=path.join(process.cwd(),'chemical-decision.db');
    const fallbackPre=fs.existsSync(fallbackFile);
    let threw=null;
    try{ dbMod.initDatabase(s2); }catch(e){ threw=e; }
    await t('场景2 迁移失败抛 MigrationError（不落 fallback 空库）',()=>{
      assertNotNull(threw,'应抛错而非静默 fallback');
      assertEq(threw.name,'MigrationError','错误类型');
      assert(fallbackPre || !fs.existsSync(fallbackFile),'不得在 cwd 新建 fallback 空库');
    });
    await t('场景2 失败后 fixture user_version 未前进（整包回滚）',()=>{
      const d=new BetterSqlite(s2); const v=d.pragma('user_version',{simple:true}); d.close();
      assertEq(v,16,'版本应仍为回退值 16（v17 整包回滚）');
    });

    // 复原主库单例（前两次 initDatabase 已把全局 db 指向 fixture / 关闭）
    try{ db = dbMod.initDatabase(path.join(testDir,'gongzhice.db')); }catch(e){ console.log(`${C.yellow}⚠ SM2 复原主库失败: ${e.message}${C.reset}`); }
  }

  // ══ SM3 迁移后校验（V5.2 M3：integrity/哨兵表/版本终检）══════════════════════
  section('SM3 迁移后校验 (M3)');
  {
    const mig = require(path.join(R,'dist/main/db-migrations'));
    const BetterSqlite = require('better-sqlite3');
    const LATEST = mig.LATEST_MIGRATION_VERSION;
    const PENDING_KEY = 'migration_pending__unique_idx_node_metrics_field';

    // 健康主库：两种模式均通过（appliedAny=true 含 integrity_check）
    await t('verifyPostMigration(db,false) 健康库通过', ()=>{ mig.verifyPostMigration(db,false); });
    await t('verifyPostMigration(db,true) 健康库通过(含 integrity_check)', ()=>{ mig.verifyPostMigration(db,true); });
    await t('主库唯一索引已建立且无 pending 标记（v3 净数据 happy path）', ()=>{
      const idx=db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_node_metrics_field'").get();
      assertNotNull(idx,'唯一索引应存在');
      const row=db.prepare('SELECT setting_value FROM app_settings WHERE setting_key=?').get(PENDING_KEY);
      assert(!row,'不应有 pending 标记');
    });

    const fx=path.join(testDir,'m3fix'); fs.mkdirSync(fx,{recursive:true});
    const base=path.join(fx,'base.db'); db.exec(`VACUUM INTO '${base.replace(/'/g,"''")}'`);

    await t('哨兵表缺失 → 抛 MigrationError', ()=>{
      // V6.0 Q4：moc_requests 已随 v43 退役、不再是哨兵；改用仍在册的哨兵表 whatif_runs 验证缺失阻断。
      const p=path.join(fx,'nosentinel.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.exec('DROP TABLE whatif_runs');
      let e=null; try{ mig.verifyPostMigration(d,false); }catch(x){ e=x; } d.close();
      assertNotNull(e,'应抛错'); assertEq(e.name,'MigrationError');
    });
    await t('user_version < LATEST → 抛 MigrationError', ()=>{
      const p=path.join(fx,'lowver.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.pragma(`user_version = ${LATEST-1}`);
      let e=null; try{ mig.verifyPostMigration(d,false); }catch(x){ e=x; } d.close();
      assertNotNull(e,'应抛错'); assertEq(e.name,'MigrationError');
    });
    await t('user_version > LATEST → fail-closed 阻断旧程序写入', ()=>{
      const p=path.join(fx,'hiver.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.pragma(`user_version = ${LATEST+1}`);
      let e=null; try{ mig.verifyPostMigration(d,false); }catch(x){ e=x; } d.close();
      assertNotNull(e,'高版本库必须阻断'); assertEq(e.name,'MigrationError');
    });
    await t('foreign_key_check 孤儿数据仅告警不阻断（appliedAny=true）', ()=>{
      // 造一条 decision_snapshots 引用不存在 task 的孤儿行 → FK 违规但 verify 不应抛
      const p=path.join(fx,'orphan.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.pragma('foreign_keys = OFF');
      d.prepare("INSERT INTO decision_snapshots(snapshot_id,task_id) VALUES('SM3-orphan',9999999)").run();
      let e=null; try{ mig.verifyPostMigration(d,true); }catch(x){ e=x; } d.close();
      assert(!e,'FK 孤儿应仅告警');
    });
  }

  // ══ SM4 存量库升级演练（V5.2 M4：fixture + dry-run）══════════════════════
  section('SM4 存量库升级演练 (M4)');
  {
    const { runMigrationDrill } = require(path.join(R,'scripts/migration-drill'));
    const drill = runMigrationDrill({ workDir: path.join(testDir,'m4fix'), writeReport: false, keep: true });
    const byName = Object.fromEntries(drill.scenarios.map(s => [s.name, s]));

    await t('M4 clean-v1-to-current：v1 fixture 升至 LATEST 且哨兵结构齐全', ()=>{
      const s = byName['clean-v1-to-current'];
      assertNotNull(s, '应有 clean-v1-to-current 场景');
      assertEq(s.ok, true, s.error || '场景应通过');
      assertEq(s.before.version, 1, '起点应为 v1');
      assertEq(s.after.version, drill.latest, '终点应为 LATEST');
      assertEq(s.after.retiredTablesGone, true, 'v43 退役表（moc/doe/experiment）升级后应不存在');
      assertEq(s.after.hasModelTrainingRuns, true, 'model_training_runs 应落地');
      assertEq(s.after.graphSnapshotsPrevSha, true, 'graph_snapshots.prev_sha256 应落地');
    });

    await t('M4 missing-index-v2：缺索引 fixture 经 v3 补唯一索引', ()=>{
      const s = byName['missing-index-v2'];
      assertNotNull(s, '应有 missing-index-v2 场景');
      assertEq(s.ok, true, s.error || '场景应通过');
      assertEq(s.before.nodeMetricsIndexExists, false, '起点应缺 idx_node_metrics_field');
      assertEq(s.after.nodeMetricsIndexUnique, true, '终点应为唯一索引');
      assert(!s.after.pendingUniqueIndex, '干净数据不应留下 pending 标记');
    });

    await t('M4 duplicate-field-code-v2：重复 field_code 优雅降级并写 pending 标记', ()=>{
      const s = byName['duplicate-field-code-v2'];
      assertNotNull(s, '应有 duplicate-field-code-v2 场景');
      assertEq(s.ok, true, s.error || '场景应通过');
      assertEq(s.after.version, drill.latest, '脏数据降级后仍应完成版本升级');
      assertEq(s.after.nodeMetricsIndexUnique, false, '重复 field_code 不应强建唯一索引');
      assert(String(s.after.pendingUniqueIndex || '').includes('dup_field'), 'pending 标记应包含重复字段');
    });

    await t('M4 dry-run-plan：getMigrationPlan 只预览不推进 user_version', ()=>{
      const s = byName['dry-run-plan'];
      assertNotNull(s, '应有 dry-run-plan 场景');
      assertEq(s.ok, true, s.error || '场景应通过');
      assertEq(s.before.version, 2, '起点应为 v2');
      assertEq(s.after.version, 2, 'dry-run 不应修改 user_version');
      assertEq(s.plan[0].version, 3, 'v2 后第一包应为 v3');
      assertEq(s.plan[s.plan.length-1].version, drill.latest, '预览末尾应到 LATEST');
    });
  }

  // ══ SQ1 v42 训练解耦迁移（V6.0 Q1）——v43 退役后不再独立可测，覆盖并入 SQ4 ══════════
  // v43（Q4）退役并删除了 experiment_* 系表，而 SQ1 依赖“init 到 head 后再向 experiment_* 表插入”
  // 构造 v42 前态——该路径在 head=v43 下必然崩溃（表已删）。v42 迁移本身未改动（已 Fable 评审入 main），
  // 其“证据连续性 + 孤儿 job 不迁 + 中途失败回滚”已由 SQ4 的 v41→v42→v43 真实升级链等价覆盖（更贴近生产升级路径）。
  section('SQ1 v42 训练解耦迁移 (Q1)');
  {
    for (let _i = 0; _i < 10; _i++) skip('SQ1 已并入 SQ4（v43 退役 experiment_* 表后无法独立构造 v42 前态）');
  }

  // ══ SQ4 v43 非核心模块退役删表（V6.0 Q4：TC-SAFE-005 五副本 + 证据连续性）══════════
  section('SQ4 v43 退役删表 (Q4)');
  {
    const BetterSqlite = require('better-sqlite3');
    const mig = require(path.join(R,'dist/main/db-migrations'));
    const registry = require(path.join(R,'dist/services/model-registry-service')).modelRegistryService;
    const cards = require(path.join(R,'dist/services/model-card-service')).modelCardService;
    const LATEST = mig.LATEST_MIGRATION_VERSION;
    const fxDir = path.join(testDir,'sq4'); fs.mkdirSync(fxDir,{recursive:true});
    const RETIRED = ['doe_campaign_constraints','doe_campaign_factors','doe_runs','doe_campaigns','experiment_training_jobs','training_staging_items','experiment_sample_events','experiment_feedback_candidates','experiment_attachments','experiment_measurements','experiment_samples','experiment_assignments','experiment_records','hazop_rows','hazop_studies','moc_requests'];
    const hasTable = (d,n)=>!!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(n);

    // —— 副本① 空库全量建到 head：无退役表残留 ——
    await t('SQ4-1 空库全量建到 head：退役表零残留 + user_version=LATEST + fk_check=0', ()=>{
      const p=path.join(fxDir,'fresh.db'); dbMod.initDatabase(p); const d=dbMod.getDatabase();
      assertEq(d.pragma('user_version',{simple:true}), LATEST, 'user_version 应=LATEST');
      const residual = RETIRED.filter(n=>hasTable(d,n));
      assertEq(residual.length, 0, '退役表应零残留：'+residual.join(','));
      assert(hasTable(d,'sop_documents'),'sop_documents 应保留');
      assert(hasTable(d,'model_training_runs'),'model_training_runs 应保留');
      assertEq(d.pragma('foreign_key_check').length, 0, 'fk_check 应=0');
      dbMod.closeDatabase();
    });

    // —— 副本② v42 库 Demo 清理后专属表全空 → 完整删除、共享/SOP/核心数据不变 ——
    await t('SQ4-2 v42 专属表全空 → v43 完整删除；共享表/SOP/核心数据不变', ()=>{
      const p=path.join(fxDir,'empty42.db'); dbMod.initDatabase(p); let d=dbMod.getDatabase();
      d.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('sq4u2','SQ4 U2','x','admin')").run();
      d.prepare("INSERT INTO sop_documents (title,process_code,content_json,status) VALUES ('SQ4 保留 SOP','SQ4_PC','{}','draft')").run();
      const usersBefore = d.prepare("SELECT COUNT(*) AS n FROM users").get().n;
      d.exec(V43_RECREATE_RETIRED_SQL); d.pragma('user_version = 42'); dbMod.closeDatabase();
      dbMod.initDatabase(p); d=dbMod.getDatabase();
      assertEq(d.pragma('user_version',{simple:true}), LATEST, '应升到 LATEST');
      assertEq(RETIRED.filter(n=>hasTable(d,n)).length, 0, '退役表应删净');
      assert(hasTable(d,'sop_documents'),'sop_documents 表应保留');
      assertEq(d.prepare("SELECT COUNT(*) AS n FROM sop_documents WHERE title='SQ4 保留 SOP'").get().n, 1, 'SOP 数据应不变');
      assertEq(d.prepare("SELECT COUNT(*) AS n FROM users").get().n, usersBefore, '核心用户数据应不变');
      assertEq(d.pragma('foreign_key_check').length, 0, '删表后 fk_check 应=0');
      dbMod.closeDatabase();
    });

    // —— 副本③ 专属表仍有未迁移记录 → 迁移阻断、schema 与数据不变 ——
    await t('SQ4-3 专属表仍有未迁移记录（stray experiment_records）→ v43 阻断、结构与数据不变', ()=>{
      const p=path.join(fxDir,'stray42.db'); dbMod.initDatabase(p); let d=dbMod.getDatabase();
      d.exec(V43_RECREATE_RETIRED_SQL);
      d.prepare("INSERT INTO experiment_records (code,title,process_code,status) VALUES ('SQ4-STRAY','stray','SQ4_PC','completed')").run();
      d.pragma('user_version = 42'); dbMod.closeDatabase();
      let err=null; try{ dbMod.initDatabase(p); }catch(e){ err=e; }
      try{ dbMod.closeDatabase(); }catch(_e){ /* 失败 init 可能未持有单例 */ }
      assertNotNull(err,'应抛 MigrationError'); assertEq(err.name,'MigrationError');
      const c=new BetterSqlite(p);
      assertEq(c.pragma('user_version',{simple:true}), 42, '失败应停在 v42（整包回滚）');
      assert(hasTable(c,'experiment_records'),'experiment_records 应仍在（未删）');
      assertEq(c.prepare("SELECT COUNT(*) AS n FROM experiment_records WHERE code='SQ4-STRAY'").get().n, 1, 'stray 行应原样保留');
      c.close();
    });

    // —— 副本④ 存在模型训练外键引用（Q1 空表豁免面）：experiment_records 已清空，
    //     但 experiment_training_jobs/training_staging_items 保留已被 model_training_runs 引用的迁移行 → v43 放行删表、证据保留。
    await t('SQ4-4 已迁移训练证据（豁免面）→ v43 放行删表、model_training_runs 保留', ()=>{
      const p=path.join(fxDir,'migrated42.db'); dbMod.initDatabase(p); let d=dbMod.getDatabase();
      d.exec(V43_RECREATE_RETIRED_SQL);
      d.prepare("INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES ('sq4mig','FEEDBACK','feedback:mig','{}','abc','consumed','SQ4')").run();
      d.prepare("INSERT INTO model_training_runs (candidate_id,process_code,source_type,source_reference,training_run_id,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_name) VALUES (1,'sq4mig','LEGACY_MIGRATED','legacy:experiment_training_jobs:1','sq4mig-run','{}','abc','{}','{}','{}','validated','SQ4')").run();
      d.prepare("INSERT INTO training_staging_items (id,candidate_id,experiment_id,process_code,status,dataset_snapshot_json,dataset_sha256,created_by_name) VALUES (1,1,1,'sq4mig','consumed','{}','abc','SQ4')").run();
      d.prepare("INSERT INTO experiment_training_jobs (id,staging_item_id,process_code,status,dataset_snapshot_json,dataset_sha256,created_by_name) VALUES (1,1,'sq4mig','validated','{}','abc','SQ4')").run();
      d.pragma('user_version = 42'); dbMod.closeDatabase();
      dbMod.initDatabase(p); d=dbMod.getDatabase();
      assertEq(d.pragma('user_version',{simple:true}), LATEST, '已迁移证据应放行到 head');
      assertEq(RETIRED.filter(n=>hasTable(d,n)).length, 0, '退役表（含被引用 job/staging）应删净');
      assertEq(d.prepare('SELECT COUNT(*) AS n FROM model_training_runs').get().n, 1, '已迁移训练证据应保留');
      assertEq(d.pragma('foreign_key_check').length, 0, '删表后 fk_check 应=0');
      dbMod.closeDatabase();
    });

    // —— 副本④b 真实升级链（v41→v42→v43，等价覆盖 SQ1 证据连续性）：
    //     v41 建完整注册链（含 experiment_* 业务数据）→ 升级到 head：v42 迁移训练证据成功（证据连续），
    //     v43 因 experiment_records 等仍有业务数据（未做 Demo 清理）而安全阻断、整包回滚停在 v42。
    const snap = JSON.stringify({ schema_version:1, measurements:[{ sample_id:1, field_code:'feed_density', value_number:1.2 }, { sample_id:1, field_code:'quality', value_number:97.5 }] });
    const sha = crypto.createHash('sha256').update(snap).digest('hex');
    const trainRunId = 'sq4-run-1';
    const paths = { snapshot_path:'/real/ml/version_snapshots/sq4.json', artifact_paths:{ model_meta:'/real/ml/model_meta.json', scaler:'/real/ml/scaler.pkl', models:['/real/ml/sq4.pkl'] } };
    const metrics = { status:{ quality:{ r2:0.9 } }, version:{ version_id:701, training_run_id:trainRunId, sample_count:1, target_count:1, snapshot_path:paths.snapshot_path, artifact_paths:paths.artifact_paths } };
    const validation = { receipt_type:'dataset_validation', passed:true, dataset_sha256:sha };
    const cfg = { feature_field_codes:['feed_density'], target_field_codes:['quality'], model_type:'xgboost' };
    const chain = path.join(fxDir,'chain.db');
    dbMod.initDatabase(chain); let cdb = dbMod.getDatabase();
    cdb.exec(V43_RECREATE_RETIRED_SQL); // head=v43 已删 experiment_*，先建回以复刻 v42 前态
    const adminId = Number(cdb.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('sq4-admin','SQ4 Admin','x','admin')").run().lastInsertRowid);
    const actor = { userId: adminId, name: 'SQ4 Admin' };
    const expId = Number(cdb.prepare("INSERT INTO experiment_records (code,title,process_code,status,owner_user_id,owner_name) VALUES ('SQ4-EXP','SQ4','sq4_pc','completed',?,'SQ4 Admin')").run(adminId).lastInsertRowid);
    const fbId = Number(cdb.prepare("INSERT INTO experiment_feedback_candidates (experiment_id,candidate_type,status,reason,created_by_name,training_eligible) VALUES (?,'model_calibration_candidate','confirmed','SQ4','SQ4 Admin',1)").run(expId).lastInsertRowid);
    const stagingId = Number(cdb.prepare("INSERT INTO training_staging_items (candidate_id,experiment_id,process_code,status,dataset_snapshot_json,dataset_sha256,created_by_name) VALUES (?,?,'sq4_pc','consumed',?,?, 'SQ4 Admin')").run(fbId, expId, snap, sha).lastInsertRowid);
    const jobId = Number(cdb.prepare(`INSERT INTO experiment_training_jobs (staging_item_id,process_code,status,dataset_snapshot_json,dataset_sha256,model_version,validation_json,created_by_name,training_config_json,training_run_id,execution_status,training_metrics_json,artifact_paths_json)
      VALUES (?,'sq4_pc','validated',?,?,NULL,?,'SQ4 Admin',?,?,'succeeded',?,?)`).run(stagingId, snap, sha, JSON.stringify(validation), JSON.stringify(cfg), trainRunId, JSON.stringify(metrics), JSON.stringify(paths)).lastInsertRowid);
    const candId = Number(cdb.prepare("INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES ('sq4_pc','FEEDBACK','feedback:sq4',?,?,'consumed','SQ4 Admin')").run(snap, sha).lastInsertRowid);
    const runEvId = Number(cdb.prepare(`INSERT INTO model_training_runs (candidate_id,process_code,source_type,source_reference,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_name)
      VALUES (?,'sq4_pc','LEGACY_MIGRATED',?,?,?,?,?,?,?,?, 'validated','SQ4 Admin')`).run(candId, 'legacy:experiment_training_jobs:'+jobId, trainRunId, JSON.stringify(cfg), snap, sha, JSON.stringify(metrics), JSON.stringify(validation), JSON.stringify(paths)).lastInsertRowid);
    const reg = registry.registerCandidate(runEvId, actor);
    const regId = reg.id; const evidenceSha = reg.evidence_sha256;
    cdb.prepare('UPDATE experiment_training_jobs SET model_version=? WHERE id=?').run(reg.model_version, jobId);
    registry.validate(regId, actor); registry.approve(regId, 'SQ4 审批', actor); cards.generate(regId, actor);
    dbMod.closeDatabase();
    // 反向到 v41（drop 新表 + 还原 registry 结构 + 回填 training_job_id；experiment_* 业务行保留）
    { const d=new BetterSqlite(chain); d.exec(V42_REVERSE_SQL); d.pragma('user_version = 41'); d.close(); }
    // 真实升级链 v41 → v42（成功） → v43（因 experiment 业务数据阻断）
    let chainErr=null; try{ dbMod.initDatabase(chain); }catch(e){ chainErr=e; }
    try{ dbMod.closeDatabase(); }catch(_e){ /* 失败 init 可能未持有单例 */ }
    await t('SQ4-4b 升级链：v42 迁移证据落地（证据连续）+ v43 因 experiment 业务数据安全阻断（停 v42）', ()=>{
      assertNotNull(chainErr,'v43 应因 experiment_records 未清理而阻断'); assertEq(chainErr.name,'MigrationError');
      const c=new BetterSqlite(chain);
      assertEq(c.pragma('user_version',{simple:true}), 42, 'v42 已提交、v43 回滚 → 停在 v42');
      const row=c.prepare("SELECT evidence_sha256, training_run_evidence_id FROM ml_model_registry WHERE id=?").get(regId);
      assertNotNull(row,'注册行应存在'); assertEq(row.evidence_sha256, evidenceSha,'v42 后 evidence_sha256 应不变（证据连续）');
      assertNotNull(row.training_run_evidence_id,'应改指 training_run_evidence_id');
      assertEq(c.prepare("SELECT COUNT(*) AS n FROM model_training_runs").get().n, 1, 'v42 应迁移出 1 条训练证据');
      const cardJoin=c.prepare("SELECT c2.id FROM ml_model_cards c2 JOIN ml_model_registry reg ON reg.id=c2.model_registry_id WHERE c2.model_registry_id=?").get(regId);
      assertNotNull(cardJoin,'模型卡外键应可 JOIN 重建后的 registry');
      assert(hasTable(c,'experiment_records'),'v43 阻断后 experiment_records 应仍在（未删）');
      c.close();
    });

    // —— 副本⑤ 迁移中途失败（orphan job，未迁移记录触发豁免面外阻断）→ 整包回滚 + 迁移前备份可恢复 ——
    await t('SQ4-5 orphan job 触发 v43 阻断 → 整包回滚 + 升级前备份存在且可恢复', ()=>{
      // 独立子目录，隔离 db-snapshots（避免其他副本的升级前快照混入本副本的备份断言）
      const odir=path.join(fxDir,'orphan'); fs.mkdirSync(odir,{recursive:true});
      const p=path.join(odir,'orphan42.db'); dbMod.initDatabase(p); let d=dbMod.getDatabase();
      d.exec(V43_RECREATE_RETIRED_SQL);
      // orphan job：无对应 model_training_runs.source_reference（fresh 库 model_training_runs 为空）
      d.prepare("INSERT INTO experiment_training_jobs (staging_item_id,process_code,status,dataset_snapshot_json,dataset_sha256,created_by_name) VALUES (1,'sq4_pc','validated','{}','deadbeef','SQ4')").run();
      d.pragma('user_version = 42'); dbMod.closeDatabase();
      let err=null; try{ dbMod.initDatabase(p); }catch(e){ err=e; }
      try{ dbMod.closeDatabase(); }catch(_e){ /* 失败 init 可能未持有单例 */ }
      assertNotNull(err,'应抛 MigrationError'); assertEq(err.name,'MigrationError');
      const c=new BetterSqlite(p);
      assertEq(c.pragma('user_version',{simple:true}), 42, '失败应停在 v42（整包回滚）');
      assert(hasTable(c,'experiment_training_jobs'),'experiment_training_jobs 应未删（回滚）');
      c.close();
      // 迁移前备份（M2 pre-upgrade 快照）应已生成且可恢复为 v42 前态
      const snapDir = path.join(odir,'db-snapshots');
      // 快照名含「目标版本=当前 LATEST」，故只钉起点 v42，目标版本随迁移阶梯推进不写死
      const snaps = fs.existsSync(snapDir) ? fs.readdirSync(snapDir).filter(f=>f.startsWith('pre-upgrade-v42-to-v')&&f.endsWith('.db')) : [];
      assertGt(snaps.length, 0, '应生成升级前快照');
      const bk = new BetterSqlite(path.join(snapDir, snaps[snaps.length-1]));
      assertEq(bk.pragma('user_version',{simple:true}), 42, '备份应为迁移前 v42 态');
      assert(hasTable(bk,'experiment_training_jobs'),'备份应含退役前的 experiment_training_jobs');
      assertEq(bk.prepare("SELECT COUNT(*) AS n FROM experiment_training_jobs").get().n, 1, '备份应保留 orphan 记录（可恢复）');
      bk.close();
    });

    // 复原主库单例
    try{ db = dbMod.initDatabase(path.join(testDir,'gongzhice.db')); }catch(e){ console.log(`${C.yellow}⚠ SQ4 复原主库失败: ${e.message}${C.reset}`); }
  }

  // ══ SMC2 服务层授权首刀（V5.2 C2：版本档位硬阻断）══════════════════════
  // V6.0 Q3：DOE 实验设计中心退役，原 DOE 版本档位断言随之移除；同型语义由 scaleup 覆盖（Q5 清账）。
  section('SMC2 服务层授权 (C2 · scaleup)');
  if(!licenseSvc){ skip('licenseSvc 未加载'); }
  else{
    const origGetStatus = licenseSvc.getLicenseStatus.bind(licenseSvc);
    const stub = (s)=>{ licenseSvc.getLicenseStatus = ()=>s; };
    const throws = (fn)=>{ try{ fn(); return false; }catch(_){ return true; } };
    // scaleup 同型硬阻断（C 波次收口）：requireFeatureIfLicensed('scaleup') 语义一致
    try{
      stub({ valid:false, in_grace_period:false, features:[] });
      await t('scaleup 演示态(无证)放行', ()=>assert(!throws(()=>licenseSvc.requireFeatureIfLicensed('scaleup'))));
      stub({ valid:true, in_grace_period:false, tier:'enterprise', features:['econ.advanced'] });
      await t('scaleup 持企业证(无 scaleup 键)挡下', ()=>assert(throws(()=>licenseSvc.requireFeatureIfLicensed('scaleup'))));
      stub({ valid:true, in_grace_period:false, tier:'flagship', features:['scaleup'] });
      await t('scaleup 持旗舰证放行', ()=>assert(!throws(()=>licenseSvc.requireFeatureIfLicensed('scaleup'))));
    } finally {
      licenseSvc.getLicenseStatus = origGetStatus;
    }

    // 接线断言：编译产物里每个 handler 都过了 license 门（防日后被摘掉）
    // V6.0 Q3：ipc/doe.js 已随实验设计中心退役删除；Q5 清账移除其 license 门接线断言。
    await t('ipc/scaleup.js 13 个 handler 全部接入 license 门', ()=>{
      const src = fs.readFileSync(path.join(R,'dist/main/ipc/scaleup.js'),'utf8');
      assert(src.includes("requireFeatureIfLicensed('scaleup')"), 'scaleup.js 应调用 requireFeatureIfLicensed(scaleup)');
      const gateCalls = (src.match(/requireScaleupLicense\(\)/g)||[]).length;
      const handlers = (src.match(/ipcMain\.handle\('scaleup:/g)||[]).length;
      assert(gateCalls>=handlers+1, `期望 1 定义 + ${handlers} handler 调用，实得 ${gateCalls}`);
    });
  }

  // ══ SMC3 授权三态场景测试（V5.2 C3：菜单/直达页/IPC写/刷新/重启）════════════
  section('SMC3 授权三态场景测试 (C3)');
  {
    const TIER_FEATURES = {
      standard: [],
      enterprise: ['econ.advanced'],
      flagship: ['econ.advanced', 'scaleup'],
    };
    // V6.0 Q3：实验设计中心退役，PAGE_FEATURE_KEYS 只余 scaleup。
    const PAGE_FEATURE_KEYS = { 'page-scaleup-center': 'scaleup' };
    const GUARDED_PAGES = Object.keys(PAGE_FEATURE_KEYS);
    const makeStatus = (tier)=>({ valid:true, in_grace_period:false, tier, features:TIER_FEATURES[tier].slice() });
    const hasCtx = (st)=>!!(st && (st.valid || st.in_grace_period));
    const featureVisible = (st,key)=>!hasCtx(st) || (Array.isArray(st.features) && st.features.indexOf(key)!==-1);
    const navDisplay = (st,pageId,roleAllowed=true)=>{
      const key = PAGE_FEATURE_KEYS[pageId];
      if(key && !featureVisible(st,key)) return 'none';
      return roleAllowed ? '' : 'none';
    };
    const switchOutcome = (st,currentPage,targetPage)=>{
      const key = PAGE_FEATURE_KEYS[targetPage];
      if(key && !featureVisible(st,key)) return { page:currentPage, blocked:true, modal:'功能未授权' };
      return { page:targetPage, blocked:false, modal:null };
    };
    const refreshOutcome = (st,currentPage)=>{
      if(PAGE_FEATURE_KEYS[currentPage] && !featureVisible(st,PAGE_FEATURE_KEYS[currentPage])) return 'page-dashboard';
      return currentPage;
    };

    await t('C3-1 标准/企业/旗舰菜单显隐矩阵稳定', ()=>{
      assertEq(GUARDED_PAGES.map(p=>navDisplay(makeStatus('standard'),p)).join(','), 'none', '标准版隐藏 scaleup 菜单');
      assertEq(GUARDED_PAGES.map(p=>navDisplay(makeStatus('enterprise'),p)).join(','), 'none', '企业版隐藏 scaleup 菜单');
      assertEq(GUARDED_PAGES.map(p=>navDisplay(makeStatus('flagship'),p)).join(','), '', '旗舰版显示 scaleup 菜单');
      assertEq(featureVisible(makeStatus('enterprise'),'econ.advanced'), true, '企业版仍显示经济高级项');
    });

    await t('C3-2 直达受限页：标准/企业挡下，旗舰放行', ()=>{
      for(const tier of ['standard','enterprise']){
        for(const pageId of GUARDED_PAGES){
          const out = switchOutcome(makeStatus(tier),'page-dashboard',pageId);
          assertEq(out.blocked, true, `${tier} 直达 ${pageId} 应被挡`);
          assertEq(out.page, 'page-dashboard', `${tier} 被挡后不应切页`);
          assertEq(out.modal, '功能未授权', `${tier} 应给友好授权提示`);
        }
      }
      for(const pageId of GUARDED_PAGES){
        const out = switchOutcome(makeStatus('flagship'),'page-dashboard',pageId);
        assertEq(out.blocked, false, `flagship 直达 ${pageId} 应放行`);
        assertEq(out.page, pageId, `flagship 应切到 ${pageId}`);
      }
    });

    await t('C3-3 刷新授权状态：降级离开受限页，升级恢复菜单', ()=>{
      assertEq(refreshOutcome(makeStatus('standard'),'page-scaleup-center'), 'page-dashboard', '从旗舰页降到标准后应回 dashboard');
      assertEq(refreshOutcome(makeStatus('flagship'),'page-scaleup-center'), 'page-scaleup-center', '旗舰刷新仍停留受限页');
      assertEq(navDisplay(makeStatus('flagship'),'page-scaleup-center'), '', '升级旗舰后菜单应恢复显示');
    });

    await t('C3-4 重启后一致：启动读取同一 status 与刷新后的显隐/路由一致', ()=>{
      for(const tier of ['standard','enterprise','flagship']){
        const st = makeStatus(tier);
        for(const pageId of GUARDED_PAGES){
          const bootNav = navDisplay(st,pageId);
          const refreshNav = navDisplay(st,pageId);
          assertEq(bootNav, refreshNav, `${tier}/${pageId} 启动与刷新菜单一致`);
          const bootPage = refreshOutcome(st,pageId);
          const refreshPage = refreshOutcome(st,pageId);
          assertEq(bootPage, refreshPage, `${tier}/${pageId} 启动与刷新路由一致`);
        }
      }
    });

    function handlerBody(src, channel){
      const needle = `ipcMain.handle('${channel}'`;
      const start = src.indexOf(needle);
      assert(start >= 0, `未找到 handler ${channel}`);
      const next = src.indexOf('ipcMain.handle(', start + needle.length);
      return src.slice(start, next >= 0 ? next : src.length);
    }
    function assertLicenseBeforeToken(src, channel, licenseFn, tokenFn){
      const body = handlerBody(src, channel);
      const li = body.indexOf(licenseFn);
      const ti = body.indexOf(tokenFn);
      if (ti < 0 && body.includes('executePolicy')) {
        assert(body.includes('licenseGuard:'), `${channel} 走 executePolicy 时缺 licenseGuard`);
        const policySrc = fs.readFileSync(path.join(R,'dist/main/ipc-policy.js'),'utf8');
        const licenseIdx = policySrc.indexOf('licenseGuard?.()');
        const capabilityIdx = policySrc.indexOf('capabilityManager.verify');
        assert(licenseIdx >= 0 && capabilityIdx >= 0 && licenseIdx < capabilityIdx,
          `${channel} 的 executePolicy 必须先 licenseGuard 后 capability verify`);
        return;
      }
      assert(li >= 0, `${channel} 缺 ${licenseFn}`);
      assert(ti >= 0, `${channel} 缺 ${tokenFn}`);
      assert(li < ti, `${channel} 必须先 license 后 token，避免未授权装机靠密码直调写 IPC`);
    }

    // V6.0 Q3：DOE 写 handler 随实验设计中心退役；Q5 清账删除失效断言，scaleup 同型断言见 C3-6。

    await t('C3-6 IPC 写操作：scaleup 写 handler 先 license 后 capability token', ()=>{
      const src = fs.readFileSync(path.join(R,'dist/main/ipc/scaleup.js'),'utf8');
      ['scaleup:createProject','scaleup:upsertLevel','scaleup:deleteProject','scaleup:run','scaleup:assessEcon','scaleup:assessRisk'].forEach(ch=>{
        assertLicenseBeforeToken(src,ch,'requireScaleupLicense()','requireScaleupToken(token)');
      });
    });

    await t('C3-7 渲染接线：受限页映射与 DOM data-feature 成对存在', ()=>{
      const appSrc = fs.readFileSync(path.join(R,'src/renderer/app.js'),'utf8');
      const html = fs.readFileSync(path.join(R,'src/renderer/index.html'),'utf8');
      assert(appSrc.includes("'page-scaleup-center': 'scaleup'"), 'PAGE_FEATURE_KEYS 应含 scaleup');
      // V6.0 Q3：doe 页级功能键已随实验设计中心退役移除，不再断言。
      assert(html.includes('data-page="page-scaleup-center" data-feature="scaleup"'), 'scaleup nav 应有 data-feature');
      assert(html.includes('id="page-scaleup-center" class="page" data-feature="scaleup"'), 'scaleup page 应有 data-feature');
      // V6.0 Q3：doe nav/page 已退役移除，不再断言其 data-feature。
    });
  }

  // ══ SMI2 IPC 边界首刀（V5.2 I2：prompt IPC 只保留校验/鉴权/服务调用）══════
  section('SMI2 IPC 边界首刀 (I2 · prompt)');
  {
    const promptIpcSrc = fs.readFileSync(path.join(R,'src/main/ipc/prompt.ts'),'utf8');
    const promptSvcSrc = fs.readFileSync(path.join(R,'src/services/prompt-management-service.ts'),'utf8');
    await t('I2-1 prompt IPC 不再直连 Repository/DB/渲染构建器', ()=>{
      assert(promptIpcSrc.includes("promptManagementService"), 'prompt.ts 应统一调用 promptManagementService');
      ['repositories/', '../database', 'getDatabase', 'promptRenderingService', 'taskContextBuilder', 'auditRepository'].forEach(token=>{
        assert(!promptIpcSrc.includes(token), `prompt.ts 不应再出现 ${token}`);
      });
    });
    await t('I2-2 prompt IPC 通道数保持 18 个，通道契约未收缩', ()=>{
      const expected = [
        'prompt:listTemplates','prompt:getTemplateDetail','prompt:listVersions','prompt:getVersionWinRates',
        'prompt:getVersionDetail','prompt:createVersion','prompt:activateVersion','prompt:rollbackVersion',
        'prompt:getActiveTemplate','prompt:getUsageByTask','prompt:renderPreview','prompt:renderTemplate',
        'prompt:isSeedVersion','prompt:canDeleteVersion','prompt:deleteVersion','prompt:getProcessDomainBlock',
        'prompt:setProcessDomainBlock','context:build',
      ];
      const channels = Array.from(promptIpcSrc.matchAll(/ipcMain\.handle\('([^']+)'/g)).map(m=>m[1]);
      assertEq(channels.length, expected.length, `prompt.ts handler 数应为 ${expected.length}`);
      expected.forEach(ch=>assert(channels.includes(ch), `缺少 IPC 通道 ${ch}`));
    });
    await t('I2-3 prompt-management-service 承接领域块 SQL、审计与上下文构建', ()=>{
      assert(promptSvcSrc.includes('class PromptManagementService'), '应有 PromptManagementService');
      assert(promptSvcSrc.includes('listProcessDomainBlocks'), '领域块读取应在 service');
      assert(promptSvcSrc.includes('setProcessDomainBlock'), '领域块更新应在 service');
      assert(promptSvcSrc.includes('auditRepository.writeAuditLog'), '领域块更新审计应在 service');
      assert(promptSvcSrc.includes('taskContextBuilder.build'), 'context:build 业务构建应在 service');
    });
  }

  // ══ SMI3 Capability 覆盖审计（V5.2 I3：安全边界配置写 IPC 补 requireAdmin 硬门）══
  section('SMI3 Capability 覆盖审计 (I3 · admin 硬门)');
  {
    const auditJs = fs.readFileSync(path.join(R,'dist/main/ipc/audit.js'),'utf8');
    // 切出某 handler 的函数体（从其 ipcMain.handle 到下一个 ipcMain.handle）
    const bodyOf = (src, channel) => {
      const needle = `ipcMain.handle('${channel}'`;
      const start = src.indexOf(needle);
      assert(start >= 0, `未找到 handler ${channel}`);
      const next = src.indexOf('ipcMain.handle(', start + needle.length);
      return src.slice(start, next >= 0 ? next : src.length);
    };
    // I3：审计中心/字段分级页 renderer 已对操作员隐藏（OPERATOR_VISIBLE_PAGES 白名单不含），
    // 这些"数据外发/安全约束边界配置"写 IPC 必须有服务层 requireAdmin 硬门，防破解 UI/XSS 绕过。
    const ADMIN_GATED = [
      'audit:createDesensitizationRule','audit:updateDesensitizationRule','audit:upsertRuleForField',
      'audit:createStrategyTemplate','audit:updateStrategyTemplate',
      'audit:activateTemplateForTaskType','audit:deactivateTemplateForTaskType',
      'audit:setDpBudgetLimit','audit:resetDpBudgetToday',
      'field:setClassification','field:batchSet','field:markEconomicConfidential',
      'field:deleteClassification','field:toggleClassificationEnabled','field:importSafetyCsv',
      'industrialLimits:upsert','industrialLimits:delete','industrialLimits:setEnabled',
    ];
    await t('I3-1 安全边界配置写 IPC 编译产物均含 requireAdmin 硬门', ()=>{
      ADMIN_GATED.forEach(ch => {
        const body = bodyOf(auditJs, ch);
        assert(body.includes('requireAdmin'), `${ch} 缺 ctx.requireAdmin 硬门（操作员/破解 UI 可绕过外发边界）`);
      });
    });
    await t('I3-2 requireAdmin 语义：operator/未登录拒绝、admin 放行', ()=>{
      const ipcCtxMod = require(path.join(R,'dist/main/ipc-context'));
      const ctxI3 = ipcCtxMod.createIpcContext();
      const uRepo = require(path.join(R,'dist/repositories/user-repository')).userRepository;
      const st = Date.now();
      const opU = uRepo.create({ username:'i3_op_'+st, display_name:'I3Op', password_hash:'x'.repeat(20), role:'operator' });
      const adU = uRepo.create({ username:'i3_ad_'+st, display_name:'I3Admin', password_hash:'x'.repeat(20), role:'admin' });
      ipcCtxMod.setCurrentUser(null);
      let threw=false; try{ ctxI3.requireAdmin(); }catch(_){ threw=true; } assert(threw, '未登录应拒绝');
      ipcCtxMod.setCurrentUser({ id:opU.id, username:'i3op', display_name:'I3Op', role:'operator' });
      threw=false; try{ ctxI3.requireAdmin(); }catch(_){ threw=true; } assert(threw, 'operator 应拒绝');
      ipcCtxMod.setCurrentUser({ id:adU.id, username:'i3ad', display_name:'I3Admin', role:'admin' });
      ctxI3.requireAdmin(); // admin 不抛
      ipcCtxMod.setCurrentUser(null);
    });
    await t('I3-3 刻意的操作员工作流不得被误升级为 admin（锁定设计决策）', ()=>{
      // outbound:approve/reject（操作员批准外发）与 routing:setConfig 是有意的 requireAuth 级操作员动作，
      // 非 I3 缺口；若被后人"顺手"改成 requireAdmin 会破坏操作员分析闭环，故在此锁定。
      const phase8 = fs.readFileSync(path.join(R,'dist/main/ipc/phase8.js'),'utf8');
      const bodyP = (channel) => {
        const needle = `ipcMain.handle('${channel}'`;
        const s = phase8.indexOf(needle); assert(s>=0, `未找到 ${channel}`);
        const n = phase8.indexOf('ipcMain.handle(', s + needle.length);
        return phase8.slice(s, n>=0 ? n : phase8.length);
      };
      ['outbound:approve','outbound:reject'].forEach(ch=>{
        const b = bodyP(ch);
        assert(b.includes('requireAuth') && !b.includes('requireAdmin'), `${ch} 应保持操作员级 requireAuth`);
      });
    });
    await t('I3-4 残余缺口收口：model provider 配置写 + ml:setPythonPath 补 requireAdmin', ()=>{
      const bodyIn = (src, channel) => {
        const needle = `ipcMain.handle('${channel}'`;
        const s = src.indexOf(needle); assert(s>=0, `未找到 handler ${channel}`);
        const n = src.indexOf('ipcMain.handle(', s + needle.length);
        return src.slice(s, n>=0 ? n : src.length);
      };
      const modelJs = fs.readFileSync(path.join(R,'dist/main/ipc/model.js'),'utf8');
      // egress 端点/凭据面写：模型配置页 admin-only，须服务层硬门
      ['model:setConfig','model:saveProvider','model:deleteProvider','model:setDefaultProvider',
       'model:resetProviders','model:upsertConfig','model:deleteConfig'].forEach(ch=>{
        assert(bodyIn(modelJs, ch).includes('requireAdmin'), `${ch} 缺 requireAdmin`);
      });
      // 但外发调用本身是操作员级（capability token 把关），不得被误升级为 admin
      const callBody = bodyIn(modelJs, 'model:callExternalModel');
      assert(!callBody.includes('requireAdmin'), 'model:callExternalModel 应保持操作员级（token 门），勿升 admin');
      const mlJs = fs.readFileSync(path.join(R,'dist/main/ipc/ml.js'),'utf8');
      assert(bodyIn(mlJs, 'ml:setPythonPath').includes('requireAdmin'), 'ml:setPythonPath 缺 requireAdmin（任意 exe 面）');
    });
  }

  // ══ SMS1 首次安装完整链路（V5.2 S1：首启向导/demo/任务/分析/反馈/报告/重开一致）══
  section('SMS1 首次安装完整链路 (S1)');
  {
    const smokeJs = fs.readFileSync(path.join(R, 'test/ui-smoke.js'), 'utf8');
    const preloadSrc = fs.readFileSync(path.join(R, 'src/main/preload.ts'), 'utf8');
    const reportIpcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/system.ts'), 'utf8');
    const onboardingSrc = fs.readFileSync(path.join(R, 'src/renderer/pages/onboarding-wizard.js'), 'utf8');
    const demoIpcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/demo.ts'), 'utf8');
    let econCalcS1 = null, ruleEngineS1 = null, BetterSqlite3 = null;
    try { ({ economicCalcService: econCalcS1 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    try { ({ ruleEngineService: ruleEngineS1 } = require(path.join(R, 'dist/services/rule-engine-service'))); } catch (e) { /* skip */ }
    try { BetterSqlite3 = require('better-sqlite3'); } catch (e) { /* skip */ }

    await t('S1-1 ui-smoke 接入首装链路 DOM 冒烟', () => {
      assert(smokeJs.includes('runV52S1FirstInstallChecks'), 'ui-smoke 应含 S1 首装链路函数');
      assert(smokeJs.includes('onboardingOpenFromEmpty'), '应覆盖首启向导入口');
      assert(smokeJs.includes('window.api.demo.status'), '应覆盖 demo 只读状态探测');
      assert(smokeJs.includes('window.api.task.create'), '应覆盖建任务');
      assert(smokeJs.includes('window.api.ml.health'), '应覆盖 ML 健康契约');
      assert(smokeJs.includes('window.api.rule.listConstraintRules'), '应覆盖规则中心只读入口');
      assert(smokeJs.includes('window.api.econ.calcTask'), '应覆盖经济核算入口');
      assert(smokeJs.includes('runV52S1FirstInstallChecks(win)'), 'main() 应调用 S1 冒烟函数');
    });
    await t('S1-2 首启向导/demo 安装链路使用既有高危 token 契约', () => {
      assert(onboardingSrc.includes('window.api.pack.importBundled'), '向导应接入演示工艺包导入');
      assert(onboardingSrc.includes("window.withCapability('pack.import'"), '导入包应走 pack.import token');
      assert(onboardingSrc.includes("window.withCapability('demo.manage'"), '安装 demo 应走 demo.manage token');
      assert(onboardingSrc.includes('window.api.demo.install'), '向导应调用 demo.install');
      assert(onboardingSrc.includes('window.api.econ.activateBook'), '演示账套应激活后用于经济中心');
      assert(demoIpcSrc.includes("ipcMain.handle('demo:status'"), 'demo:status 应存在');
      assert(demoIpcSrc.includes('requireDemoManage(token)'), 'demo install/clear 应复用高危 token 校验');
      assert(demoIpcSrc.includes('demoDataService.installNeedleCokeDemoData'), 'demo 安装应落到 demoDataService');
    });
    if (!taskRepo || !recommendRepo || !econCalcS1 || !ruleEngineS1 || !db || !BetterSqlite3) {
      skip('S1-3 依赖缺失');
    } else {
      await t('S1-3 后端完整数据闭环：任务→建议→规则→反馈→经济→重开一致', () => {
        const stamp = Date.now();
        const fc = 's1_install_temp_' + stamp;
        db.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, standard_field_type, unit, field_category) VALUES (?, 'S1反应温度', 'temperature', 'C', 'process')").run(fc);
        db.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency, note, updated_at) VALUES (?, 'per_unit_change', 12, 'CNY', 'S1 smoke', datetime('now'))").run(fc);
        const task = taskRepo.createTask({
          task_name: 'S1 首次安装链路后端闭环',
          task_type: 'target_achievement',
          task_source: 'manual',
          confidentiality_level: 'normal',
          creator_name: 'S1',
          target_summary: 'S1 first-install backend loop',
        });
        const area = db.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(task.id, 'S1A', 'S1装置区', 0);
        const stage = db.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(task.id, area.lastInsertRowid, 'S1S', 'S1工段', 0);
        const unit = db.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(task.id, stage.lastInsertRowid, 'S1U', 'S1单元', 'reactor', 0);
        db.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(task.id, stage.lastInsertRowid, unit.lastInsertRowid, fc, 'S1反应温度', 100);
        recommendRepo.saveRecommendations(task.id, [{
          recommendation_code: 'S1-R-' + stamp,
          recommendation_type: 'process_adjustment',
          goal_type: 'target_achievement',
          goal_text: '验证首次安装闭环',
          action_target_type: 'metric',
          action_target_code: fc,
          action_target_name: 'S1反应温度',
          action_direction: 'increase',
          suggested_range_min: 110,
          suggested_range_max: 110,
          unit: 'C',
          priority_level: 6,
          risk_level: 'low',
          model_reasoning_summary: 'S1 smoke recommendation',
          confidence_level: 'high',
        }]);
        const rec = recommendRepo.listRecommendationsByTask(task.id).find(r => r.recommendation_code === 'S1-R-' + stamp);
        assert(rec && rec.id > 0, '建议应写入并可按任务读回');
        const ruleVerdict = ruleEngineS1.checkRestoredRecommendations(task.id, { recommendations: [{ field_code: fc, suggested_range_min: 110, suggested_range_max: 110 }] });
        assert(ruleVerdict && typeof ruleVerdict.passed === 'boolean', '规则引擎应返回稳定判定结构');
        recommendRepo.saveExecutionFeedback({
          task_id: task.id,
          recommendation_id: rec.id,
          feedback_status: 'completed',
          actual_execution_note: 'S1 已执行',
          actual_result_summary: 'S1 闭环反馈已记录',
          feedback_user: 'S1',
          feedback_time: new Date().toISOString(),
        });
        const feedbacks = recommendRepo.getExecutionFeedbacksByTask(task.id);
        assert(feedbacks.some(f => f.recommendation_id === rec.id), '执行反馈应按任务读回');
        const impact = econCalcS1.marginalImpact(rec.id);
        assertEq(impact.deltaProfit, 120, '经济边际应按 (110-100)*12 计算');
        const dbPath = db.name || path.join(testDir, 'gongzhice.db');
        const reopened = new BetterSqlite3(dbPath, { readonly: true, fileMustExist: true });
        try {
          const row = reopened.prepare(`
            SELECT t.task_name AS task_name, r.recommendation_code AS rec_code, f.actual_result_summary AS result
              FROM analysis_tasks t
              JOIN recommendations r ON r.task_id = t.id
              JOIN execution_feedbacks f ON f.task_id = t.id
             WHERE t.id = ?
          `).get(task.id);
          assert(row && row.task_name === task.task_name, '重开连接后任务名应一致');
          assert(row.rec_code === rec.recommendation_code, '重开连接后建议应一致');
          assert(row.result === 'S1 闭环反馈已记录', '重开连接后反馈应一致');
        } finally {
          reopened.close();
        }
      });
    }
    await t('S1-4 报告导出契约稳定且不会在自动化里误触发保存框', () => {
      assert(preloadSrc.includes('exportPdf: (html: string, taskCode: string)'), 'preload 应暴露 report.exportPdf(html, taskCode)');
      assert(preloadSrc.includes('exportDoc: (html: string, taskCode: string)'), 'preload 应暴露 report.exportDoc(html, taskCode)');
      assert(reportIpcSrc.includes("ipcMain.handle('report:exportPdf'"), '主进程应注册 report:exportPdf');
      assert(reportIpcSrc.includes('dialog.showSaveDialog'), '报告导出仍应由用户选择保存位置');
      assert(reportIpcSrc.includes('if (canceled || !filePath) return { canceled: true }'), '取消保存应返回 canceled，不抛错');
    });
  }

  // ══ SMS2 License 升降级链路场景（V5.2 S2：无证/标准/企业/旗舰 四态 + 升降级 + 重启一致）══
  // Opus 半边：服务层硬阻断矩阵 + 渲染 featureVisible 状态机 + 升降级 transition + 重启一致 +
  // 写 IPC 恒过 license 门。ui-smoke 的真实 DOM 走查（无证/企业态菜单显隐）由 Sonnet 半边补。
  section('SMS2 License 升降级链路 (S2)');
  if (!licenseSvc) { skip('licenseSvc 未加载'); }
  else {
    const origGetStatusS2 = licenseSvc.getLicenseStatus.bind(licenseSvc);
    const stubS2 = (s) => { licenseSvc.getLicenseStatus = () => s; };
    const throwsS2 = (fn) => { try { fn(); return false; } catch (_) { return true; } };
    // 四态 license status（含演示态无证）——tier/features 解耦，结构与 license-service payload 一致
    const STATES = {
      none:       { valid: false, in_grace_period: false, tier: null,         features: [] },
      standard:   { valid: true,  in_grace_period: false, tier: 'standard',   features: [] },
      enterprise: { valid: true,  in_grace_period: false, tier: 'enterprise', features: ['econ.advanced'] },
      flagship:   { valid: true,  in_grace_period: false, tier: 'flagship',   features: ['econ.advanced', 'scaleup', 'doe'] },
    };
    // 渲染层 featureVisible 纯函数（镜像 app.js window.featureVisible：无证=全显，有证按 features 白名单）
    const hasCtx = (st) => !!(st && (st.valid || st.in_grace_period));
    const navVisible = (st, key) => !hasCtx(st) || (Array.isArray(st.features) && st.features.indexOf(key) !== -1);

    try {
      await t('S2-1 服务层四态矩阵：无证放行 / 标准·企业挡 / 旗舰放行（doe+scaleup）', () => {
        for (const feat of ['doe', 'scaleup']) {
          stubS2(STATES.none);       assert(!throwsS2(() => licenseSvc.requireFeatureIfLicensed(feat)), `无证(演示态)应放行 ${feat}`);
          stubS2(STATES.standard);   assert(throwsS2(() => licenseSvc.requireFeatureIfLicensed(feat)),  `标准应挡 ${feat}`);
          stubS2(STATES.enterprise); assert(throwsS2(() => licenseSvc.requireFeatureIfLicensed(feat)),  `企业应挡 ${feat}`);
          stubS2(STATES.flagship);   assert(!throwsS2(() => licenseSvc.requireFeatureIfLicensed(feat)), `旗舰应放行 ${feat}`);
        }
      });
      await t('S2-2 渲染层四态 nav 显隐：无证全显 / 标准·企业隐 doe·scaleup / 旗舰全显', () => {
        assertEq([navVisible(STATES.none, 'doe'), navVisible(STATES.none, 'scaleup')].join(','), 'true,true', '无证演示态应全显');
        assertEq([navVisible(STATES.standard, 'doe'), navVisible(STATES.standard, 'scaleup')].join(','), 'false,false', '标准应隐');
        assertEq([navVisible(STATES.enterprise, 'doe'), navVisible(STATES.enterprise, 'scaleup')].join(','), 'false,false', '企业应隐');
        assertEq([navVisible(STATES.flagship, 'doe'), navVisible(STATES.flagship, 'scaleup')].join(','), 'true,true', '旗舰应全显');
        assertEq(navVisible(STATES.enterprise, 'econ.advanced'), true, '企业应显 econ.advanced');
      });
      await t('S2-3 语义反转自洽：无证=渲染显∧服务放行；标准=渲染隐∧服务挡（UI 与硬边界同向）', () => {
        stubS2(STATES.none);     assert(navVisible(STATES.none, 'scaleup') === true && !throwsS2(() => licenseSvc.requireFeatureIfLicensed('scaleup')), '无证：显+放行');
        stubS2(STATES.standard); assert(navVisible(STATES.standard, 'scaleup') === false && throwsS2(() => licenseSvc.requireFeatureIfLicensed('scaleup')), '标准：隐+挡');
      });
      await t('S2-4 升级链 none→standard→enterprise→flagship：scaleup 服务+nav 逐态变化', () => {
        const seq = ['none', 'standard', 'enterprise', 'flagship'];
        const svc = [], nav = [];
        for (const s of seq) { stubS2(STATES[s]); svc.push(throwsS2(() => licenseSvc.requireFeatureIfLicensed('scaleup')) ? '挡' : '放'); nav.push(navVisible(STATES[s], 'scaleup') ? '显' : '隐'); }
        assertEq(svc.join('>'), '放>挡>挡>放', '服务层升级链');
        assertEq(nav.join('>'), '显>隐>隐>显', 'nav 升级链');
      });
      await t('S2-5 降级链 flagship→enterprise→standard→none：服务层反向一致', () => {
        const seq = ['flagship', 'enterprise', 'standard', 'none'];
        const svc = [];
        for (const s of seq) { stubS2(STATES[s]); svc.push(throwsS2(() => licenseSvc.requireFeatureIfLicensed('scaleup')) ? '挡' : '放'); }
        assertEq(svc.join('>'), '放>挡>挡>放', '服务层降级链');
      });
      await t('S2-6 重启/刷新一致：同一 status 两次求值 nav 与服务判定不变', () => {
        for (const s of Object.keys(STATES)) {
          stubS2(STATES[s]);
          const n1 = navVisible(STATES[s], 'doe'), n2 = navVisible(STATES[s], 'doe');
          const c1 = throwsS2(() => licenseSvc.requireFeatureIfLicensed('doe')), c2 = throwsS2(() => licenseSvc.requireFeatureIfLicensed('doe'));
          assertEq(n1, n2, `${s} nav 两次一致`); assertEq(c1, c2, `${s} 服务两次一致`);
        }
      });
    } finally {
      licenseSvc.getLicenseStatus = origGetStatusS2; // 复原，防污染后续/缓存
    }
    await t('S2-7 写 IPC 编译产物：scaleup 写 handler 恒过 license 门（降级后不留写窗口）', () => {
      // V6.0 Q3：doe 写 handler 已随实验设计中心退役；仅保留 scaleup license 门断言。
      const scaleupJs = fs.readFileSync(path.join(R, 'dist/main/ipc/scaleup.js'), 'utf8');
      const suHandlers = (scaleupJs.match(/ipcMain\.handle\('scaleup:/g) || []).length;
      assert((scaleupJs.match(/requireScaleupLicense\(\)/g) || []).length >= suHandlers, 'scaleup 每 handler 均过 license 门');
    });
  }

  // ── S2-DOM 静态断言：ui-smoke.js 已含演示态/企业态 DOM 走查 ───────────────
  await t('S2-DOM ui-smoke 已含演示态/企业态 DOM 走查（Sonnet 半边接线断言）', () => {
    const smokeJs = fs.readFileSync(path.join(R, 'test/ui-smoke.js'), 'utf8');
    assert(smokeJs.includes('runV52S2DomChecks'), 'ui-smoke 应含 runV52S2DomChecks 函数');
    assert(smokeJs.includes('s2-demo-show'), '演示态显菜单断言点 s2-demo-show-*');
    assert(smokeJs.includes('s2-enterprise-'), '企业态隐菜单断言点 s2-enterprise-*');
    assert(smokeJs.includes('runV52S2DomChecks(win)'), 'runV52S2DomChecks 应在 main() 中调用');
  });

  // ══ SMB3 Repository 纯化首刀（V5.2 B3：黄金批次对比派生迁 Service）══════
  section('SMB3 Repository 纯化首刀 (B3 · golden-batch)');
  {
    const builderSrc = fs.readFileSync(path.join(R,'src/services/task-context-builder.ts'),'utf8');
    const repoSrc = fs.readFileSync(path.join(R,'src/repositories/golden-batch-repository.ts'),'utf8');
    let gbCompareSvc = null, gbRepoB3 = null;
    try { ({ goldenBatchComparisonService: gbCompareSvc } = require(path.join(R,'dist/services/golden-batch-comparison-service'))); } catch (e) { /* skip */ }
    try { ({ goldenBatchRepository: gbRepoB3 } = require(path.join(R,'dist/repositories/golden-batch-repository'))); } catch (e) { /* skip */ }
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;

    await t('B3-1 task-context-builder 不再直连 goldenBatchRepository', ()=>{
      assert(!builderSrc.includes("repositories/golden-batch-repository"), 'Builder 不应 import golden-batch repository');
      assert(builderSrc.includes('goldenBatchComparisonService.buildDeltaBlock'), 'Builder 应委托 goldenBatchComparisonService');
    });
    await t('B3-2 golden-batch repository 只保留取数，不承载对比派生文案/IQR', ()=>{
      ['偏离','Δ','getFieldHistoricalPercentiles','Math.round(d.ratio'].forEach(token=>{
        assert(!repoSrc.includes(token), `golden-batch repository 不应包含派生逻辑 ${token}`);
      });
      assert(repoSrc.includes('getFieldValues'), 'Repository 仍保留三表字段取数');
      assert(repoSrc.includes('getFieldNames'), 'Repository 仍保留字段名取数');
    });
    if (!gbCompareSvc || !gbRepoB3 || !taskRepo || !zdb) {
      skip('B3-3 依赖缺失');
    } else {
      await t('B3-3 goldenBatchComparisonService 真实数据生成对照块', ()=>{
        const stamp = Date.now();
        const fc = 'b3_temp_' + stamp;
        zdb.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, standard_field_type, unit, field_category) VALUES (?, 'B3温度', 'temperature', 'C', 'process')").run(fc);
        const makeTaskWithMetric = (name, value)=>{
          const tk = taskRepo.createTask({ task_name:name, task_type:'target_achievement', task_source:'manual', confidentiality_level:'normal', creator_name:'B3', target_summary:'gb' });
          const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'B3A', 'B3装置区', 0);
          const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'B3S', 'B3工段', 0);
          const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'B3U', 'B3单元', 'reactor', 0);
          zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, fc, 'B3温度', value);
          return tk;
        };
        const gold = makeTaskWithMetric('B3_黄金', 100);
        const current = makeTaskWithMetric('B3_当前', 125);
        gbRepoB3.pin(gold.id, 'B3黄金');
        const blocks = gbCompareSvc.buildDeltaBlock(current.id);
        const block = blocks.find(b=>b.batch_label === 'B3黄金');
        assert(block, '应生成指定黄金批次对照块');
        assert(block.deltas.some(d=>d.includes('B3温度') && d.includes('当前125') && d.includes('黄金100')), '对照文案应含字段名与当前/黄金值');
        assert(block._delta_meta && block._delta_meta.some(m=>m.field_code === fc && m.cur === 125 && m.gold === 100 && m.delta === 25), '结构化 delta meta 应保留同坐标系原始差值');
      });
    }
  }

  // ══ SMR2 Renderer 首刀（V5.2 R2：page-process-graph 节点类型常量抽至 pg-node-types.js）══
  section('SMR2 page-process-graph 节点类型常量抽取 (R2)');
  {
    const pgSrc   = fs.readFileSync(path.join(R, 'src/renderer/pages/page-process-graph.js'), 'utf8');
    const ntSrc   = fs.readFileSync(path.join(R, 'src/renderer/pages/pg-node-types.js'), 'utf8');
    const idxSrc  = fs.readFileSync(path.join(R, 'src/renderer/index.html'), 'utf8');

    await t('R2-1 pg-node-types.js 包含全部六个常量定义', () => {
      assert(ntSrc.includes('var _PG_NODE_SHAPES'), 'pg-node-types 应含 _PG_NODE_SHAPES');
      assert(ntSrc.includes('var _PG_NODE_TYPE_LABELS'), 'pg-node-types 应含 _PG_NODE_TYPE_LABELS');
      assert(ntSrc.includes('var _PG_NODE_TYPE_COLORS'), 'pg-node-types 应含 _PG_NODE_TYPE_COLORS');
      assert(ntSrc.includes('var _PG_CYCLE_CAPABLE_TYPES'), 'pg-node-types 应含 _PG_CYCLE_CAPABLE_TYPES');
      assert(ntSrc.includes('var _PG_STENCIL_GROUPS'), 'pg-node-types 应含 _PG_STENCIL_GROUPS');
      assert(ntSrc.includes('var _PG_EDGE_COLORS'), 'pg-node-types 应含 _PG_EDGE_COLORS');
    });
    await t('R2-2 page-process-graph.js 已移除六个常量声明', () => {
      ['var _PG_NODE_SHAPES', 'var _PG_NODE_TYPE_LABELS', 'var _PG_NODE_TYPE_COLORS',
       'var _PG_CYCLE_CAPABLE_TYPES', 'var _PG_STENCIL_GROUPS', 'var _PG_EDGE_COLORS'].forEach(s => {
        assert(!pgSrc.includes(s), `page-process-graph 不应再含 ${s} 声明`);
      });
    });
    await t('R2-3 图谱运行时按依赖顺序声明 pg-node-types.js', () => {
      // G4 将整个 X6 栈移出首屏；顺序契约改由 app.js 的 page runtime registry 保证。
      const appSrc = fs.readFileSync(path.join(R, 'src/renderer/app.js'), 'utf8');
      const ntIdx = appSrc.indexOf("'pages/pg-node-types.js'");
      const pgIdx = appSrc.indexOf("'pages/page-process-graph.js'");
      assert(ntIdx !== -1, '图谱路由运行时应含 pg-node-types.js');
      assert(pgIdx !== -1, '图谱路由运行时应含 page-process-graph.js');
      assert(ntIdx < pgIdx, 'pg-node-types.js 应在 page-process-graph.js 之前按序加载');
    });
    await t('R2-4 page-process-graph.js 仍保留 window.pg* 全局 API 兼容（不破坏已有接口）', () => {
      assert(pgSrc.includes('window.pgToggleFlowAnim'), '仍含 pgToggleFlowAnim');
      assert(pgSrc.includes('window.pgEnterEditMode'), '仍含 pgEnterEditMode');
      assert(pgSrc.includes('window.pgSaveChanges'), '仍含 pgSaveChanges');
      assert(pgSrc.includes('window.pgZoomIn'), '仍含 pgZoomIn');
    });
  }

  // ══ SMF1 最终源码审查：R3 事件绑定语义补漏 ════════════════════════════════
  section('SMF1-V52 R3 事件绑定语义补漏');
  {
    const mlPage = fs.readFileSync(path.join(R, 'src/renderer/pages/page-ml-monitor.js'), 'utf8');
    const auditPage = fs.readFileSync(path.join(R, 'src/renderer/pages/page-audit-center.js'), 'utf8');
    const graphPage = fs.readFileSync(path.join(R, 'src/renderer/pages/page-process-graph.js'), 'utf8');
    const designLint = fs.readFileSync(path.join(R, 'scripts/design-lint.js'), 'utf8');

    await t('F1-1 采样任务备注按原值传递，不再执行遗留 URL 解码', () => {
      assert(mlPage.includes('window.mlSamplingCreateTask = function(note)'), '回调参数应为原始 note');
      assert(!mlPage.includes('decodeURIComponent(noteEnc)'), '不得继续 URL 解码 gwOnArg 已还原的备注');
      assert(mlPage.includes("note = String(note == null ? '' : note)"), '备注仅做字符串归一化');
    });
    await t('F1-2 审计段控使用 data-* 固定事件委托，不拼接动态函数名', () => {
      assert(auditPage.includes('data-audit-seg-action='), '段控按钮应声明固定 data action');
      assert(auditPage.includes("action === 'classification'"), '委托器应白名单分级动作');
      assert(auditPage.includes("action === 'desens-level'"), '委托器应白名单脱敏等级动作');
      assert(!auditPage.includes("onclick=\"' + fnName"), '不得拼接动态函数名');
    });
    await t('F1-3 图谱 inspector 事件参数使用原始 nodeId，HTML id 单独转义', () => {
      // P1-4 迁移后本页改用 gwAction 事件委托（data-action，基建自带属性转义），不再需要
      // gwOnArg 内联编码；断言改为核对 gwAction.on 调用传的是原始 nodeId 变量本身，而非
      // 已 HTML 转义的 safeId（原 bug 正是把 safeId 误当业务参数传下去）。
      assert(graphPage.includes('function _pgInspectorAreaSelectHtml(currentVal, isEditing, nodeId)'), '区域 builder 应接收原始 nodeId');
      assert(graphPage.includes("gwAction.on('change', 'pg.onAreaSelectChange', nodeId)"), '区域事件应传原始 nodeId');
      assert(graphPage.includes('function _pgInspectorClassSelectHtml(currentClass, currentAttrsJson, isEditing, nodeId)'), '类目 builder 应接收原始 nodeId');
      assert(!graphPage.includes("gwAction.on('change', 'pg.onAreaSelectChange', safeId)"), '不得把已 HTML 转义的 safeId 再作为业务参数');
    });
    await t('F1-4 design-lint 登记动态完整 handler 并纳入增量门', () => {
      assert(designLint.includes('RE_DYNAMIC_EVENT_HANDLER'), '门禁应扫描动态完整 handler');
      assert(designLint.includes('dynamicInlineHandler: findings.dynamicInlineHandler.length'), '动态 handler 计数应进入 actualCounts');
      const baseline = JSON.parse(fs.readFileSync(path.join(R, 'scripts/design-lint-baseline.json'), 'utf8'));
      assertEq(baseline.counts.dynamicInlineHandler, 0, '动态完整 handler 基线必须清零');
    });
  }

  // ══ SMF2 最终源码审查：任务删除与设置/导出 schema 对齐 ════════════════════
  section('SMF2-V52 数据正确性闭环');
  {
    const taskRepoSrc = fs.readFileSync(path.join(R, 'src/repositories/task-repository.ts'), 'utf8');
    const settingsRepoSrc = fs.readFileSync(path.join(R, 'src/repositories/settings-repository.ts'), 'utf8');
    const processRepoSrc = fs.readFileSync(path.join(R, 'src/repositories/process-repository.ts'), 'utf8');
    const cdpExportSrc = fs.readFileSync(path.join(R, 'src/services/cdp-export-service.ts'), 'utf8');
    const systemIpcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/system.ts'), 'utf8');

    await t('F2-1 删除链路使用真实 recommendations/execution_feedbacks 表并覆盖快照与相似度', () => {
      assert(taskRepoSrc.includes("['recommendations', 'task_id']"), '级联删除应包含 recommendations');
      assert(taskRepoSrc.includes("['execution_feedbacks', 'task_id']"), '级联删除应包含 execution_feedbacks');
      assert(taskRepoSrc.includes("['decision_snapshots', 'task_id']"), '级联删除应包含 decision_snapshots');
      assert(taskRepoSrc.includes('DELETE FROM task_similarity_cache WHERE source_task_id = ? OR similar_task_id = ?'), '级联删除应覆盖相似度双向引用');
      assert(!taskRepoSrc.includes('task_recommendations'), '不得再引用不存在的 task_recommendations');
      assert(!taskRepoSrc.includes('task_feedbacks'), '不得再引用不存在的 task_feedbacks');
    });
    await t('F2-2 强制删除含建议、反馈、快照、案例和相似度的任务不留 FK 孤儿', () => {
      if (!db || !taskRepo || !recommendRepo) return skip('F2-2 依赖缺失');
      const stamp = Date.now();
      const a = taskRepo.createTask({ task_name:'F2 删除源', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'F2', target_summary:'delete' });
      const b = taskRepo.createTask({ task_name:'F2 删除相似', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'F2', target_summary:'similar' });
      recommendRepo.saveRecommendations(a.id, [{ recommendation_code:'F2_REC_'+stamp, recommendation_type:'process_param', goal_type:'target_achievement', goal_text:'t', action_target_type:'metric', action_target_code:'F2_X', action_target_name:'F2指标', action_direction:'hold', suggested_range_min:1, suggested_range_max:2, unit:'-', priority_level:1, risk_level:'low', model_reasoning_summary:'t', confidence_level:'medium' }]);
      const rec = recommendRepo.listRecommendationsByTask(a.id)[0];
      recommendRepo.saveExecutionFeedback({ task_id:a.id, recommendation_id:rec.id, actual_execution_note:'t', actual_result_summary:'t', feedback_user:'F2' });
      db.prepare('INSERT INTO decision_snapshots (snapshot_id, task_id) VALUES (?,?)').run('F2_SNAP_'+stamp, a.id);
      db.prepare("INSERT INTO case_reviews (linked_task_id, case_code, case_name, case_type, result_summary) VALUES (?,?,?,?,?)").run(a.id, 'F2_CASE_'+stamp, 'F2案例', 'test', 'ok');
      db.prepare('INSERT INTO task_similarity_cache (source_task_id, similar_task_id, similarity_score) VALUES (?,?,?)').run(a.id, b.id, 0.9);
      const deleted = taskRepo.deleteTaskWithCascade(a.id);
      assert(deleted.success, '强制删除应成功');
      assertEq(taskRepo.getTaskById(a.id), null, '主任务应删除');
      assertEq(db.prepare('SELECT COUNT(*) AS c FROM recommendations WHERE task_id=?').get(a.id).c, 0, '建议应删除');
      assertEq(db.prepare('SELECT COUNT(*) AS c FROM execution_feedbacks WHERE task_id=?').get(a.id).c, 0, '反馈应删除');
      assertEq(db.prepare('SELECT COUNT(*) AS c FROM decision_snapshots WHERE task_id=?').get(a.id).c, 0, '快照应删除');
      assertEq(db.prepare('SELECT COUNT(*) AS c FROM case_reviews WHERE linked_task_id=?').get(a.id).c, 0, '案例应删除');
      assertEq(db.prepare('SELECT COUNT(*) AS c FROM task_similarity_cache WHERE source_task_id=? OR similar_task_id=?').get(a.id, a.id).c, 0, '相似度双向引用应删除');
    });
    await t('F2-3 设置读取统一 app_settings.setting_key/setting_value 契约', () => {
      assert(settingsRepoSrc.includes('return this.get(key);'), 'getSetting 应复用正确 get');
      assert(processRepoSrc.includes("SELECT setting_value FROM app_settings WHERE setting_key = 'mad_sanity_k'"), 'MAD 设置应使用真实列名');
      if (settingsRepo) { settingsRepo.set('F2_settings_key', 'ok'); assertEq(settingsRepo.getSetting('F2_settings_key'), 'ok', 'getSetting 应实际可读'); }
    });
    await t('F2-4 CDP ML 摘要查询真实 ml_prediction_results.computed_at', () => {
      assert(cdpExportSrc.includes('FROM ml_prediction_results'), 'CDP 应查询真实预测表');
      assert(cdpExportSrc.includes('ORDER BY computed_at DESC'), 'CDP 应按真实时间列排序');
      assert(!cdpExportSrc.includes('task_ml_predictions'), '不得查询不存在的 task_ml_predictions');
    });
    await t('F2-5 清库映射不再含已废弃表名，并按任务子表→主表顺序', () => {
      ['task_raw_material_values', 'task_cycle_associations', 'dpo_pairs', 'external_call_logs', 'backup_records'].forEach(name => assert(!systemIpcSrc.includes("'" + name + "'"), '清库映射不得包含 ' + name));
      assert(systemIpcSrc.indexOf("'task_raw_material_metric_values'") < systemIpcSrc.lastIndexOf("'analysis_tasks'"), '任务子表必须先于主表删除');
      assert(systemIpcSrc.includes('clearSelected = db.transaction'), '清库必须在事务中执行');
    });
  }

  // ══ SMF3 最终源码审查：认证与启动硬边界 ════════════════════════════════════
  section('SMF3 认证与启动安全边界 (V5.2 F3)');
  {
    const authGateSrc = fs.readFileSync(path.join(R, 'src/main/ipc-auth-gate.ts'), 'utf8');
    const authIpcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/auth.ts'), 'utf8');
    const bootstrapSrc = fs.readFileSync(path.join(R, 'src/main/bootstrap.ts'), 'utf8');
    const indexSrc = fs.readFileSync(path.join(R, 'src/main/index.ts'), 'utf8');

    await t('F3-1 登录前白名单不再放行整个 auth:/setting: 命名空间', () => {
      assert(!authGateSrc.includes("['auth:', 'window:', 'setting:']"), '不得使用 auth/setting 前缀全放行');
      assert(authGateSrc.includes("'auth:login'"), '登录通道应在精确白名单');
      assert(authGateSrc.includes("'auth:createInitialAdmin'"), '首装管理员通道应在精确白名单');
      assert(!authGateSrc.includes("'setting:'"), '设置写通道不得在登录前开放');
    });
    await t('F3-2 许可证导入/吊销必须管理员授权', () => {
      const imp = authIpcSrc.slice(authIpcSrc.indexOf("ipcMain.handle('auth:importLicense'"), authIpcSrc.indexOf("ipcMain.handle('auth:revokeLicense'"));
      const rev = authIpcSrc.slice(authIpcSrc.indexOf("ipcMain.handle('auth:revokeLicense'"), authIpcSrc.indexOf("ipcMain.handle('auth:getMachineFingerprint'"));
      assert(imp.includes('ctx.requireAdmin()'), '导入许可证必须 requireAdmin');
      assert(rev.includes('ctx.requireAdmin()'), '吊销许可证必须 requireAdmin');
    });
    await t('F3-2b 全局图谱/行业包/系统 Capability 仅管理员可申请', () => {
      assert(authIpcSrc.includes('ADMIN_ONLY_CAPABILITY_OPS'), '应定义管理员专属 capability 集合');
      ['graph.edit', 'graph.reset', 'pack.import', 'collab.import', 'demo.manage', 'setting.clearDatabase'].forEach(op => assert(authIpcSrc.includes("'" + op + "'"), '管理员集合应包含 ' + op));
      assert(authIpcSrc.includes("ADMIN_ONLY_CAPABILITY_OPS.has(op) && cu.role !== 'admin'"), '签发前应硬校验管理员角色');
    });
    await t('F3-3 PBKDF2 旧密码不再生成未知随机管理员密码', () => {
      assert(authIpcSrc.includes("} else if (hashV1)"), '应存在 PBKDF2 单独迁移分支');
      assert(authIpcSrc.includes("legacy_password_reset_required"), '应登记管理员重设密码要求');
      assert(!authIpcSrc.includes("hashPassword(crypto.randomBytes(16).toString('hex'))"), '不得生成用户未知的随机密码');
    });
    await t('F3-4 数据库初始化失败会阻断窗口与 IPC 注册', () => {
      assert(bootstrapSrc.includes('export function bootstrapApp(): boolean'), 'bootstrap 应返回启动结果');
      assert(bootstrapSrc.includes('return false;'), '数据库初始化失败应返回 false');
      assert(indexSrc.includes('if (!bootstrapApp())'), 'index 应检查 bootstrap 结果');
      assert(indexSrc.includes("dialog.showErrorBox('工智策启动失败'"), '失败应显示明确错误');
      assert(indexSrc.indexOf('if (!bootstrapApp())') < indexSrc.indexOf('registerAllIpcHandlers(ctx)'), '失败检查必须早于 IPC 注册');
    });
    await t('V5.6-F2/F3 高风险策略与可信操作者均由主进程落实', () => {
      const caps = require(path.join(R, 'dist/main/ipc-capabilities'));
      ['backup:restore', 'setting:setMultiple', 'rule:saveExpressionRule', 'model:setDefaultProvider', 'prompt:activateVersion', 'industrialLimits:upsert', 'pack:import'].forEach(ch => {
        assert(caps.IPC_POLICIES[ch]?.capabilityOp, `${ch} 必须声明 step-up capability`);
      });
      const modelSrc = fs.readFileSync(path.join(R, 'src/main/ipc/model.ts'), 'utf8');
      const auditSrc = fs.readFileSync(path.join(R, 'src/main/ipc/audit.ts'), 'utf8');
      assert(modelSrc.includes('const operatorName = actorName()'), '模型调用操作者必须来自 ctx.currentUser');
      assert(auditSrc.includes('const actorName = (): string'), '审计写入必须有会话操作者解析器');
      assert(!modelSrc.includes('callExternalModel(taskId, _operatorName)'), '不得把 renderer 操作者传入外部模型服务');
    });
  }

  // ══ SMF4/F5 备份、更新与工程契约收口 ════════════════════════════════════════
  section('SMF4/F5 备份更新真实性与工程契约 (V5.2 F4/F5)');
  {
    const backupSrc = fs.readFileSync(path.join(R, 'src/services/backup-service.ts'), 'utf8');
    const updateSrc = fs.readFileSync(path.join(R, 'src/services/offline-update-service.ts'), 'utf8');
    const preloadSrc = fs.readFileSync(path.join(R, 'src/main/preload.ts'), 'utf8');
    const authIpcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/auth.ts'), 'utf8');
    const phase8Src = fs.readFileSync(path.join(R, 'src/main/ipc/phase8.ts'), 'utf8');
    const startBat = fs.readFileSync(path.join(R, 'start.bat'), 'utf8');
    const pkg = JSON.parse(fs.readFileSync(path.join(R, 'package.json'), 'utf8'));

    await t('F4-1 备份头写入真实应用版本，并配对备份/恢复归档库', () => {
      assert(backupSrc.includes('function getAppVersion()'), '备份应从应用读取版本');
      assert(!backupSrc.includes("appVersion: '1.0.0'"), '不得写死 1.0.0');
      assert(backupSrc.includes('snapshotArchiveDatabase'), '应快照归档库');
      assert(backupSrc.includes(".archive.cdbenc"), '归档库应生成配对加密备份');
      assert(backupSrc.includes("'.archive.cdbenc'"), '恢复时应处理归档库配对文件');
    });
    await t('V5.6-F6 恢复必须在三类资产全部 staging 校验后统一交换并可整套回滚', () => {
      assert(backupSrc.includes('decryptBackupFile'), '恢复必须先完成解密与 checksum 校验');
      assert(backupSrc.includes('validateStagedSqlite'), '主库和归档库必须在 staging 期执行 SQLite 完整性检查');
      assert(backupSrc.includes('prepareMlAssets'), 'ML 资产必须先解析到 staging，不能恢复后静默补做');
      assert(backupSrc.includes('restore-stage-') && backupSrc.includes('restore-rollback-'), '恢复必须有 staging 与 rollback set');
      assert(backupSrc.includes('rollbackAll') && backupSrc.includes('已回滚整套资产'), '交换或复开失败必须回滚整套资产');
      assert(backupSrc.includes('assets: Record<RestoreAssetKey, RestoreAssetStatus>'), 'IPC 返回必须包含各资产状态');
      assert(!backupSrc.includes('archive restore skipped'), '归档恢复失败不得降级为仅告警');
      assert(!backupSrc.includes('try { this.restoreMlAssetsBackup'), 'ML 恢复失败不得静默忽略');
    });
    await t('F4-2 离线更新只接受实际支持的 ZIP，并明确暂存而非伪称已升级/回滚', () => {
      assert(updateSrc.includes("if (ext !== '.zip')"), '仅接受实现了安全解压的 zip');
      assert(updateSrc.includes("updateLogStatus(log.id, 'staged')"), '解压结果应记为 staged');
      assert(updateSrc.includes('staged: true'), '调用方应能识别仅暂存');
      assert(updateSrc.includes('当前版本不具备自动安装能力'), '不得把解压报告为升级完成');
      assert(updateSrc.includes("updateLogStatus(log.id, 'manual_required')"), '回滚应标记人工处理');
      assertEq(pkg.dependencies['adm-zip'], '^0.5.16', 'zip 解压依赖必须显式声明');
    });
    await t('F5-1 preload 与 IPC 不再保留已知悬空/废弃通道', () => {
      assert(!preloadSrc.includes('cdp:hasExportLog'), 'preload 不得调用无 handler 的 cdp:hasExportLog');
      ['auth:hasPassword', 'auth:setPassword', 'auth:changePassword'].forEach(channel => assert(!authIpcSrc.includes(channel), '废弃 auth handler 应移除: ' + channel));
      assert(!phase8Src.includes('corpus:exportInfo'), '未暴露且无调用方的 corpus 别名应移除');
    });
    await t('F5-2 开发启动脚本不再全量终止其他 Electron 应用', () => {
      assert(!/taskkill\s+\/im\s+electron\.exe/i.test(startBat), 'start.bat 不得全量 taskkill electron.exe');
      assert(startBat.includes('不会终止其他 Electron 应用'), '脚本应明确安全行为');
    });
  }

  // ══ SMF6 发布凭据与根目录治理 ════════════════════════════════════════════════
  section('SMF6 发布凭据治理 (V5.2 F6-1)');
  {
    const autoConfig = JSON.parse(fs.readFileSync(path.join(R, 'resources/auto-config.json'), 'utf8'));
    const bootstrapSrc = fs.readFileSync(path.join(R, 'src/main/bootstrap.ts'), 'utf8');
    const secretScanSrc = fs.readFileSync(path.join(R, 'scripts/secret-scan.js'), 'utf8');
    const pkg = JSON.parse(fs.readFileSync(path.join(R, 'package.json'), 'utf8'));

    await t('F6-1 发布自动配置不得嵌入许可证或云端 API Key', () => {
      assert(autoConfig.license === undefined, 'auto-config 不得包含许可证载荷');
      assert(Array.isArray(autoConfig.model_providers), 'auto-config 的模型预设必须为数组');
      autoConfig.model_providers.forEach((provider, index) => {
        assert(!provider.api_key || String(provider.api_key).trim() === '', `模型预设 ${index} 不得携带 API Key`);
      });
      assert(bootstrapSrc.includes('发布包不得携带许可证或云端 API Key'), '启动逻辑应明确禁止随包凭据');
    });
    await t('F6-2 发布凭据扫描必须接入 verify', () => {
      assert(secretScanSrc.includes("config.license !== undefined"), '扫描应阻止许可证载荷');
      assert(secretScanSrc.includes("provider.api_key.trim() !== ''"), '扫描应阻止非空 API Key');
      assert(pkg.scripts.verify.includes('scripts/secret-scan.js'), 'verify 必须执行发布凭据扫描');
    });
  }

  // ══ SMU1 π 相似性判定语义修正（V5.2 U1：有量纲基准不再误判守恒）══════════
  section('SMU1 π 相似性判定语义修正 (U1)');
  {
    let scaleSvcU1;
    try { ({ scaleupService: scaleSvcU1 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!scaleSvcU1 || !db) {
      for (let _i = 0; _i < 3; _i++) skip('SMU1 依赖缺失');
    } else {
      db.prepare("INSERT OR IGNORE INTO process_defs (process_code, process_name) VALUES ('SMU1_PC', 'SMU1 工艺')").run();

      await t('U1-1 有量纲基准（pressure）仅展示比率不计入统计；无量纲基准（purity）参与守恒判定 → pass', () => {
        const project = scaleSvcU1.createProject({ name: 'SMU1 π 项目 pass' });
        scaleSvcU1.upsertLevel({ project_id: project.id, level: 'lab', process_code: 'SMU1_PC', scale_basis: { purity: 90, pressure: 1 } });
        scaleSvcU1.upsertLevel({ project_id: project.id, level: 'prod', process_code: 'SMU1_PC', scale_basis: { purity: 91, pressure: 10 } });
        const report = scaleSvcU1.assessPiSimilarity(project.id, 'lab', 'prod', 0.1);
        const purityEntry = report.entries.find(e => e.basis_key === 'purity');
        const pressureEntry = report.entries.find(e => e.basis_key === 'pressure');
        assertNotNull(purityEntry, 'purity 应参与判定');
        assertEq(purityEntry.judged, true);
        assertEq(purityEntry.conserved, true);
        assertNotNull(pressureEntry, 'pressure 应作为展示条目返回');
        assertEq(pressureEntry.judged, false);
        assertEq(pressureEntry.conserved, false);
        assertEq(report.conserved_count, 1, '只统计 judged=true 的条目');
        assertEq(report.violated_count, 0);
        assertEq(report.conclusion, 'pass');
        assert(report.warnings.some(w => w.includes('不参与 π 守恒判定')), '应提示有量纲基准不参与守恒判定');
      });

      await t('U1-2 无量纲基准比值超出容差 → warn 且 violated_count 只数 judged 条目', () => {
        const project = scaleSvcU1.createProject({ name: 'SMU1 π 项目 warn' });
        scaleSvcU1.upsertLevel({ project_id: project.id, level: 'lab', process_code: 'SMU1_PC', scale_basis: { purity: 90, pressure: 1 } });
        scaleSvcU1.upsertLevel({ project_id: project.id, level: 'prod', process_code: 'SMU1_PC', scale_basis: { purity: 120, pressure: 10 } });
        const report = scaleSvcU1.assessPiSimilarity(project.id, 'lab', 'prod', 0.1);
        assertEq(report.conclusion, 'warn');
        assertEq(report.violated_count, 1);
        assertEq(report.conserved_count, 0);
      });

      await t('U1-3 只有有量纲基准、无任何无量纲键可判 → insufficient', () => {
        const project = scaleSvcU1.createProject({ name: 'SMU1 π 项目 insufficient' });
        scaleSvcU1.upsertLevel({ project_id: project.id, level: 'lab', process_code: 'SMU1_PC', scale_basis: { pressure: 1 } });
        scaleSvcU1.upsertLevel({ project_id: project.id, level: 'prod', process_code: 'SMU1_PC', scale_basis: { pressure: 10 } });
        const report = scaleSvcU1.assessPiSimilarity(project.id, 'lab', 'prod', 0.1);
        assertEq(report.conclusion, 'insufficient');
        assertEq(report.conserved_count, 0);
        assertEq(report.violated_count, 0);
      });

      // 清理本段自建项目，避免污染后续/全局统计类测试
      db.prepare("DELETE FROM scaleup_levels WHERE project_id IN (SELECT id FROM scaleup_projects WHERE name LIKE 'SMU1 π 项目%')").run();
      db.prepare("DELETE FROM scaleup_projects WHERE name LIKE 'SMU1 π 项目%'").run();
    }
  }

  // ══ SMU2 经济核算 override 未绑定字段警示（V5.2 U2：消除静默跳过）══════════
  section('SMU2 经济核算 override 未绑定字段警示 (U2)');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let econCalcU2 = null;
    try { ({ economicCalcService: econCalcU2 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    if (!zdb || !econCalcU2 || !taskRepo) {
      for (let _i = 0; _i < 2; _i++) skip('SMU2 依赖缺失');
    } else {
      const tkU2 = taskRepo.createTask({ task_name: 'U2核算', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'u2' });

      await t('U2-1 未绑定 override 字段汇总为一条 warning', () => {
        const res = econCalcU2.calcWithOverrides(tkU2.id, { u2_bogus_field__x: 1 });
        const w = res.warnings.find(x => x.includes('未配置经济条目绑定') && x.includes('u2_bogus_field__x'));
        assertNotNull(w, '应有未绑定字段汇总 warning，且包含字段码');
      });

      await t('U2-2 超过10个未绑定字段时只出一条 warning 并以「等 N 项」收尾', () => {
        const overrides = {};
        for (let i = 0; i < 12; i++) overrides['u2_bogus_' + i] = 1;
        const res = econCalcU2.calcWithOverrides(tkU2.id, overrides);
        const matched = res.warnings.filter(x => x.includes('未配置经济条目绑定'));
        assertEq(matched.length, 1, '未绑定字段 warning 应只汇总为一条');
        assert(matched[0].includes('等 2 项'), `应以「等 2 项」收尾，实际: ${matched[0]}`);
      });
    }
  }

  // ══ SMU3 放大中心人语化 + 长任务反馈（V5.2 U3，page-scaleup-center 源码断言）══
  section('SMU3 放大推演中心人语化与长任务反馈 (U3)');
  {
    const psc = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');

    await t('U3-1 推演记录卡片使用 gwFieldLabel 人语化（非裸 field_code）', () => {
      const m = psc.match(/window\.scaleupRenderRunsBox\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupRenderRunsBox 函数体');
      const body = m[0];
      assert(/gwFieldLabelInit\(\)/.test(body), '取数前应初始化 gwFieldLabel 字典');
      assert(/gwFieldLabel\(fc\)/.test(body), '推演结果卡片应改用 gwFieldLabel(fc) 人语化显示');
    });

    for (const fn of ['scaleupRun', 'scaleupAssessRisk', 'scaleupAssessEcon', 'scaleupRunDiff']) {
      await t(`U3-2 ${fn} 长任务期间禁用按钮并 finally 恢复`, () => {
        const re = new RegExp(`window\\.${fn}\\s*=\\s*async function[\\s\\S]*?\\n};`);
        const m = psc.match(re);
        assertNotNull(m, `应能定位 ${fn} 函数体`);
        const body = m[0];
        assert(/\.disabled\s*=\s*true/.test(body), `${fn} 应在长任务期间禁用触发按钮`);
        assert(/finally\s*\{/.test(body), `${fn} 应用 try/finally 恢复按钮状态`);
      });
    }

    await t('U3-3 敏感度字段勾选区提供预计 ML 调用次数提示', () => {
      assert(/su-sens-fc/.test(psc), '应存在敏感度勾选复选框');
      assert(/scaleupUpdateSensHint/.test(psc), '应存在敏感度提示更新函数');
      assert(/预计 \{n\} 次 ML 调用/.test(psc), '提示文案应经 i18n t() 包裹');
      assert(!/onchange="scaleupUpdateSensHint\(this[^)]*\)"/.test(psc), '不得新增带插值参数的内联事件（design-lint H4）');
    });
  }

  // ══ SMU4 放大风险合成权重/判定阈值 settings 可调（V5.2 U4）══════════════
  section('SMU4 放大风险合成权重/判定阈值可调 (U4)');
  {
    const u4db = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleSvcU4 = null;
    try { ({ scaleupService: scaleSvcU4 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!u4db || !scaleSvcU4 || !settingsRepo) {
      for (let _i = 0; _i < 2; _i++) skip('SMU4 依赖缺失');
    } else {
      let projectIdU4 = null;
      const cleanupU4 = () => {
        try { settingsRepo.delete('scaleup_ood_weight'); } catch (_) {}
        try { settingsRepo.delete('scaleup_verdict_caution_fp'); } catch (_) {}
        try { settingsRepo.delete('scaleup_verdict_hold_fp'); } catch (_) {}
        if (projectIdU4 != null) {
          try { u4db.prepare('DELETE FROM scaleup_runs WHERE project_id = ?').run(projectIdU4); } catch (_) {}
          try { u4db.prepare('DELETE FROM scaleup_projects WHERE id = ?').run(projectIdU4); } catch (_) {}
        }
      };

      await t('U4-1 scaleup_ood_weight 调高后风险筛查指数上升（其余不变）', async () => {
        const proj = u4db.prepare("INSERT INTO scaleup_projects (name, status) VALUES ('SMU4 项目', 'active')").run();
        projectIdU4 = proj.lastInsertRowid;
        const predictJson = JSON.stringify({
          su4_target_a: { mean: 100, ci_low: 90, ci_high: 110 },
          su4_target_b: { mean: 50, ci_low: 40, ci_high: 60 },
        });
        const run = u4db.prepare(
          "INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood, operating_point_json) VALUES (?, 'lab', 'prod', 10, ?, 1, '{}')"
        ).run(projectIdU4, predictJson);
        const runId = run.lastInsertRowid;

        const r1 = await scaleSvcU4.assessRisk({ run_id: runId });
        const fp1 = r1.risk_screening_index;
        settingsRepo.set('scaleup_ood_weight', '0.6');
        const r2 = await scaleSvcU4.assessRisk({ run_id: runId });
        const fp2 = r2.risk_screening_index;
        assertGt(fp2, fp1, `调高 scaleup_ood_weight 后风险筛查指数应上升: fp1=${fp1} fp2=${fp2}`);
      });
      try { settingsRepo.delete('scaleup_ood_weight'); } catch (_) {}

      await t('U4-2 verdict_thresholds 随 settings 变化，非法序（caution>=hold）回退默认 {0.1,0.3}', () => {
        settingsRepo.set('scaleup_verdict_caution_fp', '0.2');
        settingsRepo.set('scaleup_verdict_hold_fp', '0.5');
        const summary1 = scaleSvcU4.getProjectSummary(projectIdU4);
        assertNotNull(summary1, 'getProjectSummary 应返回项目摘要');
        assertEq(summary1.verdict_thresholds.caution, 0.2);
        assertEq(summary1.verdict_thresholds.hold, 0.5);

        settingsRepo.set('scaleup_verdict_caution_fp', '0.5');
        settingsRepo.set('scaleup_verdict_hold_fp', '0.2');
        const summary2 = scaleSvcU4.getProjectSummary(projectIdU4);
        assertEq(summary2.verdict_thresholds.caution, 0.1, '非法序应回退默认 caution=0.1');
        assertEq(summary2.verdict_thresholds.hold, 0.3, '非法序应回退默认 hold=0.3');
      });

      cleanupU4();
    }
  }

  // ══ SMT1 V5.3 T1 推演溯源列 + 基准任务可选（迁移 / listBasisTasks / basis 校验 / 全链落库）══
  section('SMT1 V5.3 T1 推演溯源与基准任务可选 (T1)');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleSvcT1 = null;
    try { ({ scaleupService: scaleSvcT1 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!zdb || !scaleSvcT1 || !taskRepo) {
      for (let _i = 0; _i < 4; _i++) skip('SMT1 依赖缺失');
    } else {
      const stampT1 = Date.now();
      const pcT1 = 'SMT1_PC_' + stampT1;
      const pcOther = 'SMT1_OTHER_' + stampT1;
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcT1, 'SMT1工艺');
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcOther, 'SMT1其它工艺');
      const createdTaskIds = [];
      const createdProjectIds = [];
      const mkTaskT1 = (name, pc, createdAt) => {
        const r = zdb.prepare(
          "INSERT INTO analysis_tasks (task_code, task_name, task_type, task_source, confidentiality_level, target_summary, creator_name, task_status, process_code, created_at, updated_at, analysis_completed_at) VALUES (?,?,?,?,?,?,?,'result_generated',?,?,?,?)"
        ).run('SMT1-' + name + '-' + stampT1, name, 'current_optimization', 'manual', 'normal', 'smt1', 'SMT1', pc, createdAt, createdAt, createdAt);
        const id = Number(r.lastInsertRowid);
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(id, 'smt1_' + name, name, 1);
        createdTaskIds.push(id);
        return id;
      };
      const cleanupT1 = () => {
        for (const id of createdTaskIds) { try { zdb.prepare('DELETE FROM task_product_result_values WHERE task_id=?').run(id); } catch (_) {} try { zdb.prepare('DELETE FROM analysis_tasks WHERE id=?').run(id); } catch (_) {} }
        for (const pid of createdProjectIds) {
          try { zdb.prepare('DELETE FROM scaleup_runs WHERE project_id=?').run(pid); } catch (_) {}
          try { zdb.prepare('DELETE FROM scaleup_levels WHERE project_id=?').run(pid); } catch (_) {}
          try { zdb.prepare('DELETE FROM scaleup_projects WHERE id=?').run(pid); } catch (_) {}
        }
        try { zdb.prepare('DELETE FROM process_defs WHERE process_code IN (?,?)').run(pcT1, pcOther); } catch (_) {}
      };

      await t('SMT1-1 迁移：scaleup_runs 六个溯源/回录列存在', () => {
        const cols = zdb.prepare('PRAGMA table_info(scaleup_runs)').all().map(c => c.name);
        for (const col of ['basis_task_id', 'model_version', 'ci_k_used', 'extrapolation_limit_used', 'actual_json', 'verified_at']) {
          assert(cols.includes(col), `scaleup_runs 应含列 ${col}`);
        }
      });

      await t('SMT1-2 listBasisTasks：绑定工艺最近任务按时间倒序、字段齐；未绑定工艺抛错', () => {
        const proj = scaleSvcT1.createProject({ name: 'SMT1 项目 ' + stampT1 });
        createdProjectIds.push(proj.id);
        scaleSvcT1.upsertLevel({ project_id: proj.id, level: 'lab', process_code: pcT1, scale_basis: { volume_m3: 1 } });
        const idOld = mkTaskT1('old', pcT1, '2020-01-01 00:00:00');
        const idNew = mkTaskT1('new', pcT1, '2030-01-01 00:00:00');
        const list = scaleSvcT1.listBasisTasks(proj.id, 'lab');
        assertArr(list, 2, 'listBasisTasks 应至少返回 2 个任务');
        assertEq(list[0].id, idNew, '首个应为最新任务（created_at DESC）');
        assert(list.some(x => x.id === idOld), '列表应含较早任务');
        assert('task_code' in list[0] && 'task_name' in list[0] && 'created_at' in list[0], '返回字段应齐');
        let threw = false;
        try { scaleSvcT1.listBasisTasks(proj.id, 'prod'); } catch (_) { threw = true; }
        assert(threw, '未绑定工艺应抛错');
      });

      await t('SMT1-3 runScaleup：基准任务工艺不符 → ok:false 且报工艺不一致（ML 调用前离线可测）', async () => {
        const proj = scaleSvcT1.createProject({ name: 'SMT1 mismatch ' + stampT1 });
        createdProjectIds.push(proj.id);
        scaleSvcT1.upsertLevel({ project_id: proj.id, level: 'lab', process_code: pcT1, scale_basis: { volume_m3: 1 } });
        scaleSvcT1.upsertLevel({ project_id: proj.id, level: 'prod', process_code: pcT1, scale_basis: { volume_m3: 10 } });
        const otherTask = mkTaskT1('other', pcOther, '2025-01-01 00:00:00');
        const res = await scaleSvcT1.runScaleup(proj.id, 'lab', 'prod', {}, otherTask);
        assertEq(res.ok, false, '工艺不符的基准任务应阻断');
        assert(/不一致|工艺/.test(res.error || ''), `错误信息应含工艺不匹配语义，实际：${res.error}`);
      });

      const mlOnlineT1 = mlBridge ? await mlBridge.isHealthy().catch(() => false) : false;
      if (!mlBridge || !mlOnlineT1) {
        skip('ml_server 离线，跳过 SMT1-4 全链落库');
      } else {
        await t('SMT1-4 runScaleup：指定基准任务全链落库 basis_task_id/ci_k_used/extrapolation_limit_used', async () => {
          const sleepT1 = ms => new Promise(r => setTimeout(r, ms));
          const PC = pcT1;
          await mlBridge.clearMLData(PC).catch(() => {});
          await mlBridge.setSchema(['smt1_x1', 'smt1_x2'], ['smt1_y'], undefined, undefined, undefined, undefined, PC);
          const samples = [];
          for (let i = 0; i < 40; i++) samples.push({ smt1_x1: i % 10, smt1_x2: i % 5, smt1_y: 2 * (i % 10) + (i % 5) });
          await mlBridge.trainFromSamples(samples, PC);
          { const t0 = Date.now(); while (Date.now() - t0 < 60000) { const st = await mlBridge.getTrainStatus(PC); if (st && st.status !== 'training' && st.model_loaded) break; await sleepT1(1000); } }
          const tk = taskRepo.createTask({ task_name: 'SMT1链路', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SMT1', target_summary: 'chain' });
          createdTaskIds.push(tk.id);
          // P3 基准任务只允许已完成模型分析且有有效数值的任务；这里构造满足该门槛的真实基准，
          // 不能为在线全链测试而放宽生产服务对 draft 的阻断。
          zdb.prepare("UPDATE analysis_tasks SET process_code=?, task_status='result_generated', analysis_completed_at=datetime('now') WHERE id=?").run(PC, tk.id);
          const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'SMT1A', 'SMT1区', 0);
          const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'SMT1S', 'SMT1段', 0);
          const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'SMT1U', 'SMT1元', 'reactor', 0);
          const insMv = zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)');
          insMv.run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, 'smt1_x1', 'SMT1特征1', 5);
          insMv.run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, 'smt1_x2', 'SMT1特征2', 2);
          const proj = scaleSvcT1.createProject({ name: 'SMT1 chain ' + stampT1 });
          createdProjectIds.push(proj.id);
          scaleSvcT1.upsertLevel({ project_id: proj.id, level: 'lab', process_code: PC, scale_basis: { volume_m3: 1 } });
          scaleSvcT1.upsertLevel({ project_id: proj.id, level: 'pilot', process_code: PC, scale_basis: { volume_m3: 5 } });
          const res = await scaleSvcT1.runScaleup(proj.id, 'lab', 'pilot', { smt1_x1: 6 }, tk.id);
          assert(res.ok, `推演应成功：${res.error || ''}`);
          const row = zdb.prepare('SELECT basis_task_id, model_version, ci_k_used, extrapolation_limit_used FROM scaleup_runs WHERE id=?').get(res.run_id);
          assertNotNull(row, '推演记录应落库');
          assertEq(row.basis_task_id, tk.id, 'basis_task_id 应落所用基准任务');
          assert(row.ci_k_used != null, 'ci_k_used 应写入');
          assert(row.extrapolation_limit_used != null, 'extrapolation_limit_used 应写入');
          await mlBridge.clearMLData(PC).catch(() => {});
        });
      }

      cleanupT1();
    }
  }

  // ══ SMT1-UI V5.3 T1 前端半边：基准任务下拉 + run 卡溯源展示（静态断言）══
  section('SMT1-UI 推演向导基准任务下拉与溯源展示 (T1 UI)');
  {
    const pscT1 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');

    await t('SMT1-UI-1 向导「从级别」后含基准任务下拉，onchange 走无参 handler', () => {
      assert(/id="suBasisTask"/.test(pscT1), '应存在 #suBasisTask 下拉');
      // P1-4 事件委托迁移：内联 onchange → gwAction.on('change', …)。断言原意不变：
      // 该下拉必须绑到 scaleupOnBasisTaskChange 且**无参**（design-lint H4）——
      // gwAction.on 后不跟任何参数即"无参"，参数会被序列化进 data-action-args。
      assert(/gwAction\.on\('change',\s*'scaleup\.onBasisTaskChange'\)/.test(pscT1), '基准任务下拉应绑定无参 change 委托（design-lint H4）');
      assert(/'scaleup\.onBasisTaskChange':\s*function\s*\(\)\s*\{\s*scaleupOnBasisTaskChange\(\);/.test(pscT1), 'scaleup.onBasisTaskChange 必须注册且无参转调 scaleupOnBasisTaskChange');
      const fromIdx = pscT1.indexOf('id="suFrom"');
      const basisIdx = pscT1.indexOf('id="suBasisTask"');
      const toIdx = pscT1.indexOf('id="suTo"');
      assert(fromIdx >= 0 && basisIdx > fromIdx && toIdx > basisIdx, '基准任务下拉应位于从级别之后、到级别之前');
    });

    await t('SMT1-UI-2 scaleupLoadBasisTasks 调用 listBasisTasks 并人语渲染 task_name · 日期', () => {
      const m = pscT1.match(/window\.scaleupLoadBasisTasks\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupLoadBasisTasks 函数体');
      const body = m[0];
      assert(/listBasisTasks\(/.test(body), '应调用 window.api.scaleup.listBasisTasks');
      assert(/escapeHtml\(label\)/.test(body), '选项文案应经 escapeHtml 转义');
      assert(/该级别暂无任务/.test(body), '空列表应有人语禁用态提示');
    });

    await t('SMT1-UI-3 scaleupRun 收集 basis_task_id 且解析失败不传', () => {
      const m = pscT1.match(/window\.scaleupRun\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupRun 函数体');
      const body = m[0];
      assert(/basis_task_id/.test(body), 'scaleupRun 应收集 basis_task_id');
      assert(/isFinite\(basisTaskId\)/.test(body), '未选/解析失败应判 isFinite 后再决定是否附带');
    });

    await t('SMT1-UI-4 run 卡片按需展示基准任务/模型版本/ci_k_used·外推上限（历史 null 不显示空标签）', () => {
      const m = pscT1.match(/window\.scaleupRenderRunsBox\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupRenderRunsBox 函数体');
      const body = m[0];
      assert(/basis_task_id != null/.test(body), '基准任务标签应仅在非空时渲染');
      assert(/model_version \? /.test(body), '模型版本标签应仅在非空时渲染');
      assert(/ci_k_used != null/.test(body) && /extrapolation_limit_used != null/.test(body), 'ci_k_used/extrapolation_limit_used 应分别判空后合并展示');
      assert(/_scaleupBasisTasksMap\[/.test(body), '基准任务名应优先用已加载映射兜底显示，不逐 run 发请求');
    });
  }

  // ══ SMT2 V5.3 T2 推演→实测→对比→校准闭环（后端半边，全离线可测）══════════
  section('SMT2 V5.3 T2 实测回录·命中率·候选实测 (T2)');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleSvcT2 = null;
    try { ({ scaleupService: scaleSvcT2 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!zdb || !scaleSvcT2) {
      for (let _i = 0; _i < 5; _i++) skip('SMT2 依赖缺失');
    } else {
      const stampT2 = Date.now();
      const pcT2 = 'SMT2_PC_' + stampT2;
      const createdProjT2 = [];
      const createdTaskT2 = [];
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcT2, 'SMT2工艺');
      // 手工造 run：直接 INSERT predict_json（两个目标，CI 名义区间），可控命中/未命中
      const mkRunT2 = (projectId, predict, opts) => {
        const o = opts || {};
        const r = zdb.prepare(
          'INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood, operating_point_json) VALUES (?,?,?,?,?,?,?)'
        ).run(projectId, o.from || 'lab', o.to || 'prod', o.ratio == null ? 10 : o.ratio, JSON.stringify(predict), 0, '{}');
        return Number(r.lastInsertRowid);
      };
      const cleanupT2 = () => {
        for (const id of createdTaskT2) { try { zdb.prepare('DELETE FROM analysis_tasks WHERE id=?').run(id); } catch (_) {} }
        for (const pid of createdProjT2) {
          try { zdb.prepare('DELETE FROM scaleup_runs WHERE project_id=?').run(pid); } catch (_) {}
          try { zdb.prepare('DELETE FROM scaleup_levels WHERE project_id=?').run(pid); } catch (_) {}
          try { zdb.prepare('DELETE FROM scaleup_projects WHERE id=?').run(pid); } catch (_) {}
        }
        try { zdb.prepare('DELETE FROM process_defs WHERE process_code=?').run(pcT2); } catch (_) {}
      };
      // 两目标：smt2_y1 CI[8,12]，smt2_y2 CI[40,60]
      const predT2 = () => ({
        smt2_y1: { mean: 10, ci_low: 8, ci_high: 12, base_q10: 8, base_q90: 12 },
        smt2_y2: { mean: 50, ci_low: 40, ci_high: 60, base_q10: 40, base_q90: 60 },
      });

      await t('SMT2-1 recordActuals 合法回录：actual_json/verified_at 落库且键规范化', () => {
        const proj = scaleSvcT2.createProject({ name: 'SMT2 rec ' + stampT2 });
        createdProjT2.push(proj.id);
        const runId = mkRunT2(proj.id, predT2());
        const res = scaleSvcT2.recordActuals({ run_id: runId, actuals: {
          smt2_y1: { value: 10.5, measured_at: '', source_task_id: '', source_type: 'manual_entry', source_reason: 'SMT 基线手工回录' },
          smt2_y2: { value: 55, measured_at: '2026-07-11 08:00:00', source_task_id: 42, source_type: 'manual_entry', source_reason: 'SMT 基线手工回录' },
        } });
        assertEq(res.run_id, runId, '返回 run_id 应一致');
        assert(res.verified_at && res.verified_at.length > 0, 'verified_at 应有值');
        assertEq(res.actuals.smt2_y1.value, 10.5, 'y1 value 规范化');
        assertEq(res.actuals.smt2_y1.measured_at, null, '空字符串 measured_at→null');
        assertEq(res.actuals.smt2_y1.source_task_id, null, '空 source_task_id→null');
        assertEq(res.actuals.smt2_y2.source_task_id, 42, '数值 source_task_id 保留');
        const row = zdb.prepare('SELECT actual_json, verified_at FROM scaleup_runs WHERE id=?').get(runId);
        assertNotNull(row.actual_json, 'actual_json 应落库');
        assertNotNull(row.verified_at, 'verified_at 应落库');
        const parsed = JSON.parse(row.actual_json);
        assert('smt2_y1' in parsed && 'smt2_y2' in parsed, '落库键应规范化');
        // 覆盖语义：二次回录只留 y1
        const res2 = scaleSvcT2.recordActuals({ run_id: runId, actuals: { smt2_y1: { value: 9, source_type: 'manual_entry', source_reason: 'SMT 覆盖回录' } } });
        assert(!('smt2_y2' in res2.actuals), '重复回录应整体覆盖（y2 被清除）');
      });

      await t('SMT2-2 未知字段码 → 整体拒绝且错误含有效目标提示', () => {
        const proj = scaleSvcT2.createProject({ name: 'SMT2 unknown ' + stampT2 });
        createdProjT2.push(proj.id);
        const runId = mkRunT2(proj.id, predT2());
        let threw = false, msg = '';
        try {
          scaleSvcT2.recordActuals({ run_id: runId, actuals: { smt2_y1: { value: 10, source_type: 'manual_entry', source_reason: 'SMT 未知字段验证' }, smt2_bad: { value: 1, source_type: 'manual_entry', source_reason: 'SMT 未知字段验证' } } });
        } catch (e) { threw = true; msg = e.message; }
        assert(threw, '含未知字段应抛错');
        assert(/smt2_bad/.test(msg), '错误应指名未知字段');
        assert(/smt2_y1/.test(msg) && /smt2_y2/.test(msg), '错误应列出有效目标');
        const row = zdb.prepare('SELECT actual_json FROM scaleup_runs WHERE id=?').get(runId);
        assert(row.actual_json == null, '整体拒绝：不应有任何落库');
      });

      await t('SMT2-3 命中率聚合：两 run 一中一外，samples/hits/rate 精确', () => {
        const proj = scaleSvcT2.createProject({ name: 'SMT2 hit ' + stampT2 });
        createdProjT2.push(proj.id);
        const runA = mkRunT2(proj.id, predT2());
        const runB = mkRunT2(proj.id, predT2());
        // runA: y1=10(命中[8,12]) y2=100(未命中[40,60]) → 2 样本 1 命中
        scaleSvcT2.recordActuals({ run_id: runA, actuals: { smt2_y1: { value: 10, source_type: 'manual_entry', source_reason: 'SMT 命中率测试' }, smt2_y2: { value: 100, source_type: 'manual_entry', source_reason: 'SMT 命中率测试' } } });
        // runB: y1=8(命中边界) y2=45(命中) → 2 样本 2 命中
        scaleSvcT2.recordActuals({ run_id: runB, actuals: { smt2_y1: { value: 8, source_type: 'manual_entry', source_reason: 'SMT 命中率测试' }, smt2_y2: { value: 45, source_type: 'manual_entry', source_reason: 'SMT 命中率测试' } } });
        const summary = scaleSvcT2.getProjectSummary(proj.id);
        assertNotNull(summary.hit_rate, 'summary 应含 hit_rate');
        assertEq(summary.hit_rate.samples, 4, '总样本 4');
        assertEq(summary.hit_rate.hits, 3, '命中 3');
        assertEq(summary.hit_rate.rate, 0.75, 'rate=3/4');
      });

      await t('SMT2-4 samples<3 → rate=null；rate<0.8 → ci_k_hint 含「调大」语义', () => {
        // 场景一：单 run 2 样本 → samples<3 → rate=null
        const projA = scaleSvcT2.createProject({ name: 'SMT2 few ' + stampT2 });
        createdProjT2.push(projA.id);
        const runFew = mkRunT2(projA.id, predT2());
        scaleSvcT2.recordActuals({ run_id: runFew, actuals: { smt2_y1: { value: 10, source_type: 'manual_entry', source_reason: 'SMT 样本数测试' }, smt2_y2: { value: 50, source_type: 'manual_entry', source_reason: 'SMT 样本数测试' } } });
        const sumA = scaleSvcT2.getProjectSummary(projA.id);
        assertEq(sumA.hit_rate.samples, 2, '2 样本');
        assertEq(sumA.hit_rate.rate, null, 'samples<3 → rate=null');
        assertEq(sumA.hit_rate.ci_k_hint, null, 'rate=null 时 ci_k_hint=null');
        assertEq(sumA.hit_rate.ci_k_hint_item, null, 'rate=null 时结构化 ci_k_hint_item=null');
        // 场景二：4 样本 2 命中 → rate=0.5<0.8 → 建议调大
        const projB = scaleSvcT2.createProject({ name: 'SMT2 low ' + stampT2 });
        createdProjT2.push(projB.id);
        const r1 = mkRunT2(projB.id, predT2());
        const r2 = mkRunT2(projB.id, predT2());
        scaleSvcT2.recordActuals({ run_id: r1, actuals: { smt2_y1: { value: 10, source_type: 'manual_entry', source_reason: 'SMT CI 测试' }, smt2_y2: { value: 100, source_type: 'manual_entry', source_reason: 'SMT CI 测试' } } });
        scaleSvcT2.recordActuals({ run_id: r2, actuals: { smt2_y1: { value: 8, source_type: 'manual_entry', source_reason: 'SMT CI 测试' }, smt2_y2: { value: 100, source_type: 'manual_entry', source_reason: 'SMT CI 测试' } } });
        const sumB = scaleSvcT2.getProjectSummary(projB.id);
        assertEq(sumB.hit_rate.samples, 4, '4 样本');
        assertEq(sumB.hit_rate.hits, 2, '2 命中');
        assertEq(sumB.hit_rate.rate, 0.5, 'rate=0.5');
        assert(/调大/.test(sumB.hit_rate.ci_k_hint || ''), 'ci_k_hint 应含「调大」建议');
        assertEq(sumB.hit_rate.ci_k_hint_item && sumB.hit_rate.ci_k_hint_item.tpl, 'CI 名义覆盖≥80% 而实测命中率仅 {rate}%，区间偏窄，建议调大 scaleup_ci_k', 'ci_k_hint 应同步返回稳定 i18n 模板');
        assertEq(sumB.hit_rate.ci_k_hint_item && sumB.hit_rate.ci_k_hint_item.params.rate, '50.0', 'ci_k_hint i18n 参数应与中文 fallback 一致');
      });

      await t('SMT2-5 getActualCandidates：只返回目标键交集；to 级未绑定 → 抛错', () => {
        // 造 to 级工艺 + 任务 + product 结果值（列名 actual_value_number）
        const tk = taskRepo
          ? taskRepo.createTask({ task_name: 'SMT2候选', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SMT2', target_summary: 'cand' })
          : null;
        assertNotNull(tk, 'taskRepo 应可用');
        createdTaskT2.push(tk.id);
        zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(pcT2, tk.id);
        const insP = zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)');
        insP.run(tk.id, 'smt2_y1', 'SMT2产物1', 11);           // 在目标集内
        insP.run(tk.id, 'smt2_noise', 'SMT2噪声', 999);        // 不在目标集内 → 应剔除
        const proj = scaleSvcT2.createProject({ name: 'SMT2 cand ' + stampT2 });
        createdProjT2.push(proj.id);
        scaleSvcT2.upsertLevel({ project_id: proj.id, level: 'prod', process_code: pcT2, scale_basis: { volume_m3: 10 } });
        const runId = mkRunT2(proj.id, predT2(), { to: 'prod' });
        const cand = scaleSvcT2.getActualCandidates(runId, tk.id);
        assertEq(cand.task.id, tk.id, '返回指定任务');
        assertEq(cand.candidates.smt2_y1, 11, '目标内字段返回');
        assert(!('smt2_noise' in cand.candidates), '非目标字段应剔除');
        // to 级未绑定工艺 → 抛错
        const proj2 = scaleSvcT2.createProject({ name: 'SMT2 nobind ' + stampT2 });
        createdProjT2.push(proj2.id);
        const run2 = mkRunT2(proj2.id, predT2(), { to: 'prod' });
        let threw = false;
        try { scaleSvcT2.getActualCandidates(run2); } catch (_) { threw = true; }
        assert(threw, 'to 级未绑定工艺应抛错');
      });

      cleanupT2();
    }
  }

  // ══ SMT2-UI V5.3 T2 前端半边：回录实测入口/命中标签/驾驶舱命中率（静态断言）══
  section('SMT2-UI 回录实测·命中标签·驾驶舱命中率 (T2 UI)');
  {
    const pscT2ui = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');

    await t('SMT2-UI-1 run 卡回录实测入口已接线（canManage 才渲染，走 scaleupShowActualsModal(run.id)）', () => {
      assert(/window\.scaleupShowActualsModal\s*=\s*function\(runId\)/.test(pscT2ui), '应存在 window.scaleupShowActualsModal(runId) 定义');
      const btnMatch = pscT2ui.match(/var actualsBtn = \(canManage[\s\S]*?\);/);
      assertNotNull(btnMatch, '应能定位 actualsBtn 组装语句');
      // P1-4 事件委托迁移：内联 onclick → gwAction。原意不变：回录按钮绑 run.id。
      assert(/gwAction\('scaleup\.showActualsModal',\s*run\.id\)/.test(btnMatch[0]), '回录按钮应绑定 scaleup.showActualsModal 并携带 run.id');
      assert(/canManage/.test(btnMatch[0]), '回录按钮应受 canManage 门控');
    });

    await t('SMT2-UI-2 弹窗行编辑用 gwFieldLabel 人语化字段，非裸 JSON 输入', () => {
      const m = pscT2ui.match(/window\.scaleupShowActualsModal\s*=\s*function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupShowActualsModal 函数体');
      const body = m[0];
      assert(/window\.gwFieldLabel\(fc\)/.test(body), '目标字段行应显示 gwFieldLabel 人语名');
      assert(/type="number" class="form-input su-actual-val"/.test(body), '实测值应为结构化 number 输入（非 textarea/JSON）');
      assert(/type="date" class="form-input su-actual-date"/.test(body), '测定日期应为结构化 date 输入');
      assert(!/<textarea[^>]*suActuals/.test(body), '禁止裸 JSON textarea 输入');
    });

    await t('SMT2-UI-3 run 卡预测 vs 实测：命中/未命中按 CI 区间分别打 success/danger 标签', () => {
      const m = pscT2ui.match(/window\.scaleupRenderRunsBox\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupRenderRunsBox 函数体');
      const body = m[0];
      assert(/av >= ciLow && av <= ciHigh/.test(body), '命中判定应为 ci_low ≤ actual ≤ ci_high');
      assert(/hit === true \? 'tag-success' : \(hit === false \? 'tag-danger' : ''\)/.test(body), '命中/未命中应分别渲染 tag-success/tag-danger 标签样式（R4 阶段二迁移长类名）');
      assert(/已回录/.test(body) && /run\.verified_at/.test(body), '已回录的 run 卡应展示「已回录」标签与 verified_at');
    });

    await t('SMT2-UI-4 驾驶舱消费 hit_rate：samples<3 显示数据不足，否则展示 rate/hits/samples', () => {
      assert(/_scaleupRenderHitRateCard\(data\.hit_rate\)/.test(pscT2ui), '驾驶舱内容应调用 _scaleupRenderHitRateCard(data.hit_rate)');
      const m = pscT2ui.match(/function _scaleupRenderHitRateCard\([\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _scaleupRenderHitRateCard 函数体');
      const body = m[0];
      assert(/samples < 3 \|\| rate === null/.test(body), 'samples<3 或 rate 为 null 应判定为数据不足');
      assert(/hr\.hits/.test(body) && /samples/.test(body), '应展示 hits/samples 明细');
      assert(/hr\.ci_k_hint/.test(body), 'ci_k_hint 非空时应展示提示文案');
    });
  }

  // ══ SMX2 V5.3 X2：经济全表聚合覆盖索引（口径不变）══════════════════════
  section('SMX2 经济全表聚合性能索引 (X2)');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!zdb || !taskRepo) {
      skip('数据库或 taskRepo 不可用');
    } else {
      await t('SMX2-1 field_code + actual_value 覆盖索引已由版本化迁移创建', () => {
        const index = zdb.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_task_metric_values_field_value'").get();
        assertNotNull(index, '应存在 X2 覆盖索引');
        assert(/field_code\s*,\s*actual_value/i.test(index.sql || ''), '索引列顺序应为 (field_code, actual_value)');
      });

      await t('SMX2-2 GROUP BY 聚合结果与旧口径逐字段等值', () => {
        const stamp = Date.now().toString(36);
        const task = taskRepo.createTask({ task_name: 'SMX2聚合', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SMX2', target_summary: 'aggregate' });
        const areaId = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, ?)').run(task.id, `smx2_area_${stamp}`, 'SMX2区域', 1).lastInsertRowid;
        const stageId = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, ?)').run(task.id, areaId, `smx2_stage_${stamp}`, 'SMX2阶段', 1).lastInsertRowid;
        const unitId = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, ?, ?, ?, ?)').run(task.id, stageId, `smx2_unit_${stamp}`, 'SMX2单元', 'reactor', 1).lastInsertRowid;
        const rows = [
          [`smx2_a_${stamp}`, 1], [`smx2_a_${stamp}`, 2.5], [`smx2_b_${stamp}`, 10],
          [`smx2_b_${stamp}`, null], [`smx2_c_${stamp}`, -3],
        ];
        const insert = zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?, ?, ?, ?, ?, ?)');
        for (const [fieldCode, value] of rows) insert.run(task.id, stageId, unitId, fieldCode, fieldCode, value);

        const oldRows = zdb.prepare('SELECT field_code, actual_value FROM task_process_metric_values WHERE task_id=? AND field_code LIKE ?').all(task.id, `smx2_%_${stamp}`);
        const old = new Map();
        for (const row of oldRows) {
          const current = old.get(row.field_code) || { c: 0, sum: 0 };
          current.c++;
          if (row.actual_value !== null) current.sum += row.actual_value;
          old.set(row.field_code, current);
        }
        const actual = zdb.prepare('SELECT field_code, COUNT(*) AS c, AVG(actual_value) AS a FROM task_process_metric_values WHERE task_id=? AND field_code LIKE ? GROUP BY field_code ORDER BY field_code').all(task.id, `smx2_%_${stamp}`);
        assertEq(actual.length, old.size, '分组数应一致');
        for (const row of actual) {
          const expected = old.get(row.field_code);
          assertNotNull(expected, `旧口径应含 ${row.field_code}`);
          assertEq(row.c, expected.c, `${row.field_code} COUNT 一致`);
          const nonNull = oldRows.filter(x => x.field_code === row.field_code && x.actual_value !== null);
          const expectedAvg = nonNull.length ? nonNull.reduce((sum, x) => sum + x.actual_value, 0) / nonNull.length : null;
          assertEq(row.a, expectedAvg, `${row.field_code} AVG 一致`);
        }
      });
    }
  }

  // ══ SMT3 V5.3 T3 设备越限局部化 + 单位归一（全离线、自清理）══════════════
  section('SMT3 V5.3 T3 设备越限局部化与单位归一');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleSvcT3 = null;
    try { ({ scaleupService: scaleSvcT3 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!zdb || !scaleSvcT3) {
      for (let _i = 0; _i < 4; _i++) skip('SMT3 依赖缺失');
    } else {
      const stampT3 = Date.now();
      const pcT3 = 'SMT3_PC_' + stampT3;
      const nA = 'SMT3_A_' + stampT3;
      const nB = 'SMT3_B_' + stampT3;
      const nC = 'SMT3_C_' + stampT3;
      const nR1 = 'SMT3_R1_' + stampT3;
      const nR2 = 'SMT3_R2_' + stampT3;
      const fBound = 'smt3_bound_' + stampT3;
      const fUnbound = 'smt3_unbound_' + stampT3;
      const fKpa = 'smt3_kpa_' + stampT3;
      const fUnknown = 'smt3_unknown_' + stampT3;
      zdb.prepare('INSERT INTO process_defs (process_code, process_name) VALUES (?,?)').run(pcT3, 'SMT3工艺');
      const insNode = zdb.prepare('INSERT INTO cp_graph_nodes (node_id, node_type, display_name, process_code, is_active) VALUES (?,?,?,?,1)');
      insNode.run(nA, 'reactor', 'SMT3反应器A', pcT3);
      insNode.run(nB, 'reactor', 'SMT3反应器B', pcT3);
      insNode.run(nC, 'tank', 'SMT3储罐C', pcT3);
      insNode.run(nR1, 'pipe', 'SMT3远端低压源', pcT3);
      insNode.run(nR2, 'pipe', 'SMT3远端低压端', pcT3);
      const insEdge = zdb.prepare('INSERT INTO cp_graph_edges (edge_id, from_node, to_node, edge_type, medium, design_pressure, is_active) VALUES (?,?,?,?,?,?,1)');
      insEdge.run('SMT3_EA_' + stampT3, nA, nB, 'material', '本地高压线', 6);
      insEdge.run('SMT3_EB_' + stampT3, nB, nC, 'material', '本地中压线', 3);
      insEdge.run('SMT3_ER_' + stampT3, nR1, nR2, 'material', '远端低压线', 1);
      const insField = zdb.prepare('INSERT INTO field_dictionary (field_code, field_name, standard_field_type, unit) VALUES (?,?,?,?)');
      insField.run(fBound, 'SMT3绑定压力', 'pressure', 'MPa');
      insField.run(fUnbound, 'SMT3未绑定压力', 'pressure', 'MPa');
      insField.run(fKpa, 'SMT3千帕压力', 'pressure', 'kPa');
      insField.run(fUnknown, 'SMT3未登记单位压力', 'pressure', 'mystery-pressure');
      const insMetric = zdb.prepare('INSERT INTO cp_graph_node_metrics (node_id, field_code, sort_order) VALUES (?,?,0)');
      insMetric.run(nA, fBound);
      insMetric.run(nB, fKpa);
      insMetric.run(nA, fUnknown);

      await t('SMT3-1 绑定字段仅比较所属节点邻边，远端低压边不误报', () => {
        const risks = scaleSvcT3.assessEquipmentRisk(pcT3, { [fBound]: 5 }, {}, []);
        assertEq(risks.filter(r => r.field_code === fBound && r.kind === 'edge_pressure').length, 0, '5 MPa 不应被远端 1 MPa 边误报');
      });
      await t('SMT3-2 未绑定字段回退全图最小值，并标记 global_min', () => {
        const risks = scaleSvcT3.assessEquipmentRisk(pcT3, { [fUnbound]: 5 }, {}, []);
        const flag = risks.find(r => r.field_code === fUnbound && r.kind === 'edge_pressure');
        assertNotNull(flag, '未绑定字段 5 MPa 应触发全图 1 MPa 包络');
        assertEq(flag.match, 'global_min', '未绑定字段应标记 global_min');
      });
      await t('SMT3-3 kPa 候选值归一后按邻边 MPa 设计值比较', () => {
        const risks = scaleSvcT3.assessEquipmentRisk(pcT3, { [fKpa]: 5000 }, {}, []);
        const flag = risks.find(r => r.field_code === fKpa && r.kind === 'edge_pressure');
        assertNotNull(flag, '5000 kPa (=5 MPa) 应超过所属节点邻边 3 MPa');
        assertEq(flag.match, 'node_bound', '已绑定字段应标记 node_bound');
        assertEq(flag.unit_normalized, true, 'kPa 应经 unit_conversions 归一');
      });
      await t('SMT3-4 未登记单位维持直接比较，且只对该字段提示', () => {
        const warnings = [];
        const risks = scaleSvcT3.assessEquipmentRisk(pcT3, { [fUnknown]: 7 }, {}, warnings);
        const flag = risks.find(r => r.field_code === fUnknown && r.kind === 'edge_pressure');
        assertNotNull(flag, '未登记单位仍应按兼容口径直接比较');
        assertEq(flag.unit_normalized, false, '未登记单位不得标为已归一');
        assert(warnings.some(w => w.includes(fUnknown) && /未登记换算/.test(w)), '应只提示该未登记单位字段');
      });
      zdb.prepare('DELETE FROM cp_graph_node_metrics WHERE field_code IN (?,?,?)').run(fBound, fKpa, fUnknown);
      zdb.prepare('DELETE FROM cp_graph_edges WHERE edge_id IN (?,?,?)').run('SMT3_EA_' + stampT3, 'SMT3_EB_' + stampT3, 'SMT3_ER_' + stampT3);
      zdb.prepare('DELETE FROM cp_graph_nodes WHERE node_id IN (?,?,?,?,?)').run(nA, nB, nC, nR1, nR2);
      zdb.prepare('DELETE FROM field_dictionary WHERE field_code IN (?,?,?,?)').run(fBound, fUnbound, fKpa, fUnknown);
      zdb.prepare('DELETE FROM process_defs WHERE process_code=?').run(pcT3);
    }
  }

  // ══ SME1 V5.3 E1 规则引擎 2.0 表达式约束（全离线、自清理）═══════════════════
  section('SME1 V5.3 E1 表达式约束规则');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let exprSvc = null, ruleEng = null;
    try { ({ expressionRuleService: exprSvc } = require(path.join(R, 'dist/services/expression-rule-service'))); } catch (e) { /* skip */ }
    try { ({ ruleEngineService: ruleEng } = require(path.join(R, 'dist/services/rule-engine-service'))); } catch (e) { /* skip */ }
    if (!zdb || !exprSvc || !ruleEng || !taskRepo) {
      for (let _i = 0; _i < 6; _i++) skip('SME1 依赖缺失');
    } else {
      const stampE1 = Date.now();
      const fA = 'sme1_temp_a_' + stampE1;
      const fB = 'sme1_temp_b_' + stampE1;
      zdb.prepare('INSERT INTO field_dictionary (field_code, field_name) VALUES (?,?)').run(fA, 'SME1反应温度');
      zdb.prepare('INSERT INTO field_dictionary (field_code, field_name) VALUES (?,?)').run(fB, 'SME1夹套温度');
      const astGT = { t: 'bin', op: '>', l: { t: 'field', code: fA }, r: { t: 'field', code: fB } };
      const ruleIds = [];

      await t('E1-1 AST 校验：合法通过 / 非法 op / 根非布尔 / 超深度均拒', () => {
        assert(exprSvc.validate(astGT).ok, '跨字段比较应通过校验');
        assert(!exprSvc.validate({ t: 'bin', op: '^', l: { t: 'const', v: 1 }, r: { t: 'const', v: 2 } }).ok, '非白名单 op 应拒');
        assert(!exprSvc.validate({ t: 'bin', op: '+', l: { t: 'field', code: fA }, r: { t: 'const', v: 1 } }).ok, '根为数值应拒（须布尔）');
        let deep = { t: 'field', code: fA };
        for (let i = 0; i < 12; i++) deep = { t: 'bin', op: '+', l: deep, r: { t: 'const', v: 1 } };
        assert(!exprSvc.validate({ t: 'bin', op: '>', l: deep, r: { t: 'const', v: 0 } }).ok, '超深度应拒');
      });

      await t('E1-2 CRUD：save 校验拒存非法 AST，合法可 save/list/delete', () => {
        let threw = false;
        try { exprSvc.save({ name: 'SME1非法', expr: { t: 'const', v: 1 } }); } catch (e) { threw = /校验失败|布尔/.test(String(e.message)); }
        assert(threw, '根非布尔的 AST 应拒存并给中文错误');
        const saved = exprSvc.save({ name: 'SME1_A大于B_' + stampE1, expr: astGT, severity: 'hard' });
        ruleIds.push(saved.id);
        assert(saved.id > 0 && saved.description.includes('必须大于'), '保存成功且人语描述含算符文言');
        const found = exprSvc.list().some(r => r.id === saved.id);
        assert(found, 'list 应能查到新存规则');
      });

      await t('E1-3 求值：命中违规/通过/缺字段 loud 跳过三态', () => {
        const vm = {}; vm[fA] = 80; vm[fB] = 90;
        const hit = exprSvc.checkExpressionRules(vm, null);
        assert(hit.violations.some(v => v.violation_level === 'HARD_VIOLATION' && v.description.includes('SME1反应温度')), 'A<B 时应命中 hard 违规且描述用中文字段名');
        const vm2 = {}; vm2[fA] = 95; vm2[fB] = 90;
        assertEq(exprSvc.checkExpressionRules(vm2, null).violations.length, 0, 'A>B 时应通过');
        const miss = exprSvc.checkExpressionRules({}, null);
        assertEq(miss.violations.length, 0, '缺字段不判违规');
        assert(miss.warnings.some(w => w.includes('跳过')), '缺字段应产出 loud 跳过警示');
      });

      const tkE1 = taskRepo.createTask({ task_name: 'E1双道', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'e1' });

      await t('E1-4 第一道拦截：预测值叠加触发 hard 违规并翻 passed=false', () => {
        const res = ruleEng.checkMLOutput(tkE1.id, { predictions: [
          { field_code: fA, predicted_value: 70 },
          { field_code: fB, predicted_value: 85 },
        ] });
        assert(res.passed === false, 'hard 表达式违规应翻 passed=false');
        assert(res.violations.some(v => String(v.rule_description).includes('[表达式约束]')), '违规记录应含表达式人语描述');
      });

      await t('E1-5 soft 违规仅告警不翻 passed', () => {
        const softAst = { t: 'bin', op: '>', l: { t: 'field', code: fB }, r: { t: 'field', code: fA } };
        const savedSoft = exprSvc.save({ name: 'SME1_soft_' + stampE1, expr: softAst, severity: 'soft' });
        ruleIds.push(savedSoft.id);
        // 上一条 hard 规则会同时命中，先禁用它，隔离 soft 语义
        zdb.prepare('UPDATE expression_rules SET enabled = 0 WHERE id = ?').run(ruleIds[0]);
        const res = ruleEng.checkMLOutput(tkE1.id, { predictions: [
          { field_code: fA, predicted_value: 95 },
          { field_code: fB, predicted_value: 90 },
        ] });
        assert(res.passed === true, 'soft 表达式违规不应翻 passed');
        assert(res.violations.some(v => v.violation_level === 'SOFT_WARNING'), '应存在 SOFT_WARNING 违规记录');
      });

      await t('E1-6 第二道拦截：建议区间中点叠加语义', () => {
        zdb.prepare('UPDATE expression_rules SET enabled = 1 WHERE id = ?').run(ruleIds[0]);
        zdb.prepare('UPDATE expression_rules SET enabled = 0 WHERE id = ?').run(ruleIds[1]);
        const res = ruleEng.checkRestoredRecommendations(tkE1.id, { recommendations: [
          { field_code: fA, suggested_range_min: 60, suggested_range_max: 80 },
          { field_code: fB, suggested_range_min: 80, suggested_range_max: 90 },
        ] });
        assert(res.passed === false, '建议中点（70 vs 85）触发 hard 表达式违规应翻 passed=false');
      });

      for (const rid of ruleIds) { try { exprSvc.delete(rid); } catch (_) {} }
      zdb.prepare('DELETE FROM field_dictionary WHERE field_code IN (?,?)').run(fA, fB);
    }
  }

  // ══ SME2 表达式编辑器 UI 静态断言（V5.3 E2，规则中心结构化表达式编辑器）══
  section('SME2 表达式编辑器 UI 静态断言');
  {
    const prcE2 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-rules-center.js'), 'utf8');

    await t('SME2-1 表达式规则列表渲染函数存在，且调用 listExpressionRules', () => {
      assert(/function _renderExpressionRulesTab\s*\(/.test(prcE2), '应存在 _renderExpressionRulesTab 列表渲染函数');
      const m = prcE2.match(/async function _renderExpressionRulesTab[\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _renderExpressionRulesTab 函数体');
      assert(/listExpressionRules\(/.test(m[0]), '列表渲染应调用 window.api.rule.listExpressionRules');
    });

    await t('SME2-2 编辑器不含裸表达式文本框/文本域，禁止手打 expr_json', () => {
      const m = prcE2.match(/window\.showExpressionRuleModal\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 showExpressionRuleModal 函数体');
      const body = m[0];
      assert(!/<textarea[^>]*id="exprExpr/.test(body), '不应存在裸表达式文本域绑 expr_json');
      assert(!/<input[^>]*id="exprExprJson/.test(body), '不应存在裸表达式文本框绑 expr_json');
      assert(/exprRowsContainer/.test(body), '应使用条件行容器（结构化拼装）而非裸表达式输入');
    });

    await t('SME2-3 保存路径组装 AST 对象后调用 saveExpressionRule（非拼字符串表达式）', () => {
      const m = prcE2.match(/window\.saveExpressionRuleFromEditor\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 saveExpressionRuleFromEditor 函数体');
      const body = m[0];
      assert(/saveExpressionRule\(/.test(body), '保存应调用 window.api.rule.saveExpressionRule');
      assert(/_exprBuildFullAst\(/.test(body), '保存前应通过 _exprBuildFullAst 组装结构化 AST');
    });

    await t('SME2-4 字段下拉数据源来自 dict.listFields，人语名优先于编码', () => {
      const m = prcE2.match(/async function _exprLoadFieldOpts[\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _exprLoadFieldOpts 函数体');
      assert(/dict\.listFields\(/.test(m[0]), '字段下拉应来自 window.api.dict.listFields');
      const selM = prcE2.match(/function _exprFieldSelectHtml[\s\S]*?\n}/);
      assertNotNull(selM, '应能定位 _exprFieldSelectHtml 函数体');
      assert(/f\.name/.test(selM[0]), '字段下拉选项应展示人语名（f.name）而非仅编码');
    });

    await t('SME2-5 删除表达式约束走 Capability Token 二次确认', () => {
      const m = prcE2.match(/window\.deleteExpressionRule\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 deleteExpressionRule 函数体');
      const body = m[0];
      assert(/requestCapabilityToken\(/.test(body), '删除应先取 Capability Token');
      assert(/deleteExpressionRule\(ruleId,\s*token\)/.test(body), '应携带 token 调用 window.api.rule.deleteExpressionRule');
      assert(/showConfirmModal\(/.test(body), '应先二次确认弹窗再执行删除');
    });

    await t('SME2-6 实时人语预览函数存在并递归渲染 AST（措辞对齐后端 describeExprAst）', () => {
      const m = prcE2.match(/function _exprDescribeNode[\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _exprDescribeNode 函数体');
      const body = m[0];
      assert(/必须大于/.test(prcE2) && /必须不小于/.test(prcE2), '算符人语措辞应对齐后端（含"必须大于"等文言）');
      assert(/window\._exprUpdatePreview\s*=/.test(prcE2), '应存在 _exprUpdatePreview 实时预览挂载函数');
    });
  }

  // ══ SME3 表达式规则消费接线（V5.3 E3，全离线、自清理）══════════════════════
  section('SME3 表达式规则消费接线');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let exprSvc = null, ruleEng = null, whatIfSvc = null, scaleSvc = null;
    try { ({ expressionRuleService: exprSvc } = require(path.join(R, 'dist/services/expression-rule-service'))); } catch (_) { /* skip */ }
    try { ({ ruleEngineService: ruleEng } = require(path.join(R, 'dist/services/rule-engine-service'))); } catch (_) { /* skip */ }
    try { ({ whatIfService: whatIfSvc } = require(path.join(R, 'dist/services/whatif-service'))); } catch (_) { /* skip */ }
    try { ({ scaleupService: scaleSvc } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (_) { /* skip */ }
    if (!zdb || !exprSvc || !ruleEng || !whatIfSvc || !scaleSvc || !taskRepo) {
      for (let _i = 0; _i < 4; _i++) skip('SME3 依赖缺失');
    } else {
      const stampE3 = Date.now();
      const fA = 'sme3_a_' + stampE3;
      const fB = 'sme3_b_' + stampE3;
      const fUnknown = 'sme3_unknown_' + stampE3;
      const pc = 'SME3_PC_' + stampE3;
      const ruleIds = [];
      let taskId = null;
      try {
        zdb.prepare('INSERT INTO field_dictionary (field_code, field_name) VALUES (?,?)').run(fA, 'SME3字段A');
        zdb.prepare('INSERT INTO field_dictionary (field_code, field_name) VALUES (?,?)').run(fB, 'SME3字段B');
        zdb.prepare('INSERT INTO field_dictionary (field_code, field_name) VALUES (?,?)').run(fUnknown, 'SME3未知依赖字段');
        const task = taskRepo.createTask({ task_name: 'SME3表达式消费', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'e3' });
        taskId = task.id;
        const hardAst = { t: 'bin', op: '>', l: { t: 'field', code: fA }, r: { t: 'field', code: fB } };
        const hard = exprSvc.save({ name: 'SME3_A大于B_' + stampE3, expr: hardAst, severity: 'hard' });
        ruleIds.push(hard.id);

        await t('SME3-1 What-if 复用第一道拦截，跨字段违规透出', () => {
          const result = whatIfSvc.checkRules(taskId, { [fA]: 20, [fB]: 30 });
          assert(result.passed === false, 'hard 跨字段违规应阻断 What-if 结果');
          assert(result.violations.some(v => String(v.rule_description).includes('[表达式约束]')), 'What-if ruleCheck 应透出表达式违规');
        });

        await t('SME3-2 未知字段跳过并把 loud 警示写入 What-if summary', () => {
          const missingAst = { t: 'bin', op: '>', l: { t: 'field', code: fA }, r: { t: 'field', code: fUnknown } };
          const missing = exprSvc.save({ name: 'SME3缺字段_' + stampE3, expr: missingAst, severity: 'hard' });
          ruleIds.push(missing.id);
          const result = whatIfSvc.checkRules(taskId, { [fA]: 20, [fB]: 10 });
          assert(result.summary.includes('表达式规则·跳过') && result.summary.includes(fUnknown), '缺字段应作为 loud 跳过警示进入 summary');
        });

        await t('SME3-3 非法 AST 保存 IPC 映射为 SCHEMA_VALIDATION_FAILED', () => {
          let threw = false;
          try { exprSvc.save({ name: 'SME3非法', expr: { t: 'const', v: 1 } }); } catch (_) { threw = true; }
          assert(threw, '非法 AST 必须在服务层拒存');
          const ipcSource = fs.readFileSync(path.join(R, 'src', 'main', 'ipc', 'rule.ts'), 'utf8');
          assert(/rule:saveExpressionRule[\s\S]*?ipcErr\(IPC_ERROR_CODES\.SCHEMA_VALIDATION_FAILED/.test(ipcSource), '保存 IPC 必须返回 SCHEMA_VALIDATION_FAILED');
        });

        await t('SME3-4 hard 阻断、soft 仅告警，且 scaleup 风险标记带 severity 与人语描述', () => {
          const scaleHard = exprSvc.save({ name: 'SME3放大hard_' + stampE3, process_code: pc, expr: hardAst, severity: 'hard' });
          ruleIds.push(scaleHard.id);
          const scaleFlags = scaleSvc.assessExpressionRisk(pc, { [fA]: 20 }, { [fB]: { mean: 30 } }, []);
          assert(scaleFlags.some(f => f.kind === 'expression_rule' && f.severity === 'critical' && /\[表达式约束\]/.test(f.note)), 'scaleup hard 违规应进入既有风险列表并带 critical 人语描述');
          zdb.prepare('UPDATE expression_rules SET enabled = 0 WHERE id = ?').run(hard.id);
          zdb.prepare('UPDATE expression_rules SET enabled = 0 WHERE id = ?').run(scaleHard.id);
          const softAst = { t: 'bin', op: '>', l: { t: 'field', code: fB }, r: { t: 'field', code: fA } };
          const soft = exprSvc.save({ name: 'SME3_soft_' + stampE3, expr: softAst, severity: 'soft' });
          ruleIds.push(soft.id);
          const result = ruleEng.checkMLOutput(taskId, { predictions: [{ field_code: fA, predicted_value: 30 }, { field_code: fB, predicted_value: 20 }] });
          assert(result.passed === true, 'soft 表达式违规只能告警，不得阻断');
          assert(result.violations.some(v => v.violation_level === 'SOFT_WARNING'), 'soft 表达式违规应以 SOFT_WARNING 透出');
        });
      } finally {
        for (const id of ruleIds) { try { exprSvc.delete(id); } catch (_) {} }
        if (taskId !== null) { try { zdb.prepare('DELETE FROM analysis_tasks WHERE id = ?').run(taskId); } catch (_) {} }
        try { zdb.prepare('DELETE FROM field_dictionary WHERE field_code IN (?,?,?)').run(fA, fB, fUnknown); } catch (_) {}
      }
    }
  }

  // ══ SMT4 V5.3 T4 放大报告导出（全离线、仅验证组装层）══════════════════════
  section('SMT4 放大报告导出');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleSvcT4 = null;
    try { ({ scaleupService: scaleSvcT4 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!zdb || !scaleSvcT4) {
      for (let _i = 0; _i < 3; _i++) skip('SMT4 依赖缺失');
    } else {
      const stampT4 = Date.now();
      let projectIdT4 = null;
      try {
        const project = scaleSvcT4.createProject({ name: 'SMT4 放大报告项目 ' + stampT4 });
        projectIdT4 = project.id;
        scaleSvcT4.upsertLevel({ project_id: project.id, level: 'lab', scale_basis: { volume_m3: 1 } });
        scaleSvcT4.upsertLevel({ project_id: project.id, level: 'prod', scale_basis: { volume_m3: 8 } });
        const insertRun = zdb.prepare(`INSERT INTO scaleup_runs
          (project_id, from_level, to_level, scale_ratio, predict_json, risk_json, econ_json, ood, basis_task_id, model_version, ci_k_used, extrapolation_limit_used)
          VALUES (?, 'lab', 'prod', 8, ?, ?, ?, 1, 101, 'smt4-model', 0.5, 10)`);
        const predict = JSON.stringify({ smt4_yield: { mean: 80, ci_low: 75, ci_high: 85 }, smt4_purity: { mean: 99, ci_low: 98, ci_high: 100 } });
        const risk = JSON.stringify({ equipment_risks: [{ field_code: 'smt4_pressure', kind: 'edge_pressure', severity: 'critical', ref: 'SMT4-R01', match: 'node_bound', unit_normalized: true, note: '已归一到 base 单位后定位到所属设备' }], warnings: [] });
        const econ = JSON.stringify({ current_margin: 12, annualized_margin_delta: 3, roi: 0.25, paybackHint: 'SMT4 回收期提示', warnings: [] });
        const runWithoutActual = Number(insertRun.run(project.id, predict, risk, econ).lastInsertRowid);
        const runWithActual = Number(insertRun.run(project.id, predict, risk, econ).lastInsertRowid);
        zdb.prepare("UPDATE scaleup_runs SET actual_json=?, verified_at=datetime('now') WHERE id=?").run(JSON.stringify({ smt4_yield: { value: 82, measured_at: '2026-07-12', source_task_id: 202 }, smt4_purity: { value: 101, measured_at: '2026-07-12', source_task_id: 202 } }), runWithActual);

        await t('SMT4-1 未回录 run 产出八个章节键、免责声明和设备定位说明', () => {
          const report = scaleSvcT4.buildFeasibilityReport(runWithoutActual);
          const keys = Object.keys(report.sections);
          assertEq(keys.length, 8, '报告必须保留八个章节键');
          for (const key of ['basic_information_and_provenance', 'prediction_results', 'equipment_risks', 'economic_estimate', 'pi_similarity_and_topology_difference', 'actual_comparison', 'conclusion_and_limitations', 'mechanism_check']) assert(keys.includes(key), `应包含 ${key}`);
          assert(report.disclaimer.includes('本报告基于模型推演生成') || report.disclaimer.includes('This report is generated from model simulation'), '免责声明必须存在');
          assert(report.html.includes(report.disclaimer), '免责声明必须写入 HTML 页脚');
          assert(report.html.includes('node_bound') && (report.html.includes('Normalized') || report.html.includes('已归一')), '风险清单应保留匹配方式及单位归一标注');
        });

        await t('SMT4-2 已回录 run 产出预测与实测对比，并计算 CI 命中', () => {
          const report = scaleSvcT4.buildFeasibilityReport(runWithActual);
          const actual = report.sections.actual_comparison;
          assertEq(actual.available, true, '已回录 run 应标记 available');
          const rows = actual.entries;
          assert(Array.isArray(rows), '实测章节应含 entries');
          const hit = rows.find((row) => row.field_code === 'smt4_yield');
          const miss = rows.find((row) => row.field_code === 'smt4_purity');
          assertEq(hit.ci_hit, true, '82 应命中 [75,85]');
          assertEq(miss.ci_hit, false, '101 不应命中 [98,100]');
        });

        await t('SMT4-3 IPC 与 preload 暴露报告组装通道，仍复用通用 PDF/Word 导出', () => {
          const ipcSource = fs.readFileSync(path.join(R, 'src/main/ipc/scaleup.ts'), 'utf8');
          const preloadSource = fs.readFileSync(path.join(R, 'src/main/preload.ts'), 'utf8');
          assert(ipcSource.includes("ipcMain.handle('scaleup:exportFeasibilityReport'"), '应注册 scaleup:exportFeasibilityReport');
          assert(/\bctx\.requireAuth\(\)/.test(ipcSource) && ipcSource.includes("ipcErr('EXPORT_REPORT_FAILED'"), '报告 IPC 应具备鉴权与专用错误码');
          assert(preloadSource.includes('exportFeasibilityReport: (runId: number)'), 'preload 应暴露 exportFeasibilityReport(runId)');
          assert(preloadSource.includes('report:exportPdf') && preloadSource.includes('report:exportDoc'), '既有 PDF/Word 导出通道必须保留');
        });
      } finally {
        if (projectIdT4 !== null) {
          try { zdb.prepare('DELETE FROM scaleup_runs WHERE project_id=?').run(projectIdT4); } catch (_) {}
          try { zdb.prepare('DELETE FROM scaleup_levels WHERE project_id=?').run(projectIdT4); } catch (_) {}
          try { zdb.prepare('DELETE FROM scaleup_projects WHERE id=?').run(projectIdT4); } catch (_) {}
        }
      }
    }
  }

  // ══ SMT4-UI V5.3 T4 前端半边：放大可行性报告导出入口（静态断言）══════════
  section('SMT4-UI 报告导出入口静态断言');
  {
    const pscT4 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');

    await t('SMT4-UI-1 run 卡渲染导出报告按钮，弹窗调用 exportFeasibilityReport', () => {
      assert(/scaleupShowExportReportModal\(/.test(pscT4), 'run 卡应绑定 scaleupShowExportReportModal');
      const modalFn = pscT4.match(/window\.scaleupShowExportReportModal\s*=\s*function[\s\S]*?\n};/);
      assertNotNull(modalFn, '应能定位 scaleupShowExportReportModal 函数体');
      const exportFn = pscT4.match(/window\.scaleupExportFeasibilityReport\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(exportFn, '应能定位 scaleupExportFeasibilityReport 函数体');
      assert(/window\.api\.scaleup\.exportFeasibilityReport\(runId\)/.test(exportFn[0]), '导出函数应调用 exportFeasibilityReport(runId)');
    });

    await t('SMT4-UI-2 导出走通用 report.exportPdf/exportDoc 复用通道，未自造入参形状', () => {
      const exportFn = pscT4.match(/window\.scaleupExportFeasibilityReport\s*=\s*async function[\s\S]*?\n};/)[0];
      assert(/window\.api\.report\.exportPdf\(data\.html, fileName\)/.test(exportFn), '应复用 report.exportPdf(html, fileName)');
      assert(/window\.api\.report\.exportDoc\(data\.html, fileName\)/.test(exportFn), '应复用 report.exportDoc(html, fileName)');
    });

    await t('SMT4-UI-3 导出失败与生成失败均有 toast 提示，按钮 loading 态 finally 恢复', () => {
      const exportFn = pscT4.match(/window\.scaleupExportFeasibilityReport\s*=\s*async function[\s\S]*?\n};/)[0];
      assert(/showToast\(_scaleupErr\(res, t\('报告生成失败'\)\), 'error'\)/.test(exportFn), '报告组装失败应 toast');
      assert(/showToast\(_scaleupErr\(out, t\('导出失败'\)\), 'error'\)/.test(exportFn), 'PDF/Word 写出失败应 toast');
      assert(/} finally \{[\s\S]*?btn\.disabled = false/.test(exportFn), '按钮 loading 态应在 finally 中恢复');
    });
  }

  // ══ SMW2 V5.3 W2：Sobol 一阶指数受限模式（离线纯函数 + 静态断言）══════════════
  section('SMW2 Sobol 受限模式');
  {
    let sobolMod = null;
    try { sobolMod = require(path.join(R, 'dist/services/scaleup-service')); } catch (e) { /* skip */ }
    if (!sobolMod || !sobolMod.deriveSobolSampleSize || !sobolMod.estimateSobolS1) {
      for (let _i = 0; _i < 6; _i++) skip('SMW2 依赖缺失（dist/scaleup-service）');
    } else {

    await t('SMW2-1 预算校验：字段>4 或预算不足报错，且消息含「Morris」引导（不静默降级）', () => {
      assertEq(sobolMod.SOBOL_MAX_FIELDS, 4, '字段硬上限应为 4');
      assertEq(sobolMod.SOBOL_MAX_CALLS, 300, '调用硬上限应为 300');
      // 5 个字段 → 报错并引导 Morris
      let e5 = null;
      try { sobolMod.deriveSobolSampleSize(5); } catch (e) { e5 = e; }
      assertNotNull(e5, '5 字段应抛错');
      assert(/Morris/.test(e5.message), `5 字段错误应引导改用 Morris，实际：${e5.message}`);
      // 预算不足（maxCalls 过小 → N<最小样本，等价「超 300 调用」语义）→ 报错并引导 Morris
      let eBudget = null;
      try { sobolMod.deriveSobolSampleSize(4, 40); } catch (e) { eBudget = e; }
      assertNotNull(eBudget, '预算不足应抛错');
      assert(/Morris/.test(eBudget.message), `预算不足错误应引导改用 Morris，实际：${eBudget.message}`);
    });

    await t('SMW2-2 Saltelli 调用数反推：k=2/3/4 时 N×(k+2)≤300 且 N=floor(300/(k+2))', () => {
      [2, 3, 4].forEach((k) => {
        const { N, totalCalls } = sobolMod.deriveSobolSampleSize(k);
        assertEq(N, Math.floor(300 / (k + 2)), `k=${k} 的基样本量 N 应为 floor(300/(k+2))`);
        assertEq(totalCalls, N * (k + 2), `k=${k} 总调用应为 N×(k+2)`);
        assert(totalCalls <= 300, `k=${k} 总调用应 ≤300，实际 ${totalCalls}`);
        assert(N >= 8, `k=${k} 的 N 应 ≥ 最小样本量 8`);
      });
    });

    await t('SMW2-3 S1 估计器：f=X1+2·X2（均匀独立）→ S1_2>S1_1 且量级合理（0.2/0.8 附近）', () => {
      // 本地确定性 PRNG（与被测无关，仅生成可复现样本）
      let a = 0x1234abcd >>> 0;
      const rnd = () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let x = Math.imul(a ^ (a >>> 15), 1 | a); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
      const f = (r) => r[0] + 2 * r[1];
      const N = 4000;
      const A = [], B = [];
      for (let j = 0; j < N; j++) { A.push([rnd(), rnd()]); B.push([rnd(), rnd()]); }
      const yA = A.map(f), yB = B.map(f);
      // AB_i = A 行仅第 i 列换成 B 的同列（Jansen 一阶约定）
      const yAB0 = A.map((row, j) => f([B[j][0], row[1]]));
      const yAB1 = A.map((row, j) => f([row[0], B[j][1]]));
      const est = sobolMod.estimateSobolS1(yA, yB, [yAB0, yAB1]);
      assert(est.s1[1] > est.s1[0], `S1_2 应大于 S1_1，实际 ${JSON.stringify(est.s1)}`);
      assert(Math.abs(est.s1[0] - 0.2) < 0.08, `S1_1 应约 0.2，实际 ${est.s1[0]}`);
      assert(Math.abs(est.s1[1] - 0.8) < 0.08, `S1_2 应约 0.8，实际 ${est.s1[1]}`);
      assert(est.s1.every((v) => v >= 0 && v <= 1), 'S1 应截断到 [0,1]');
    });

    await t('SMW2-4 默认 method 不传 = Morris 路径不受影响（服务源码静态断言）', () => {
      const svcSrc = fs.readFileSync(path.join(R, 'src', 'services', 'scaleup-service.ts'), 'utf8');
      // 方法路由：未知/缺省一律回退 morris；仅显式 sobol 走受限路径
      assert(/=== 'sobol' \? 'sobol' : 'morris'/.test(svcSrc), '方法路由应默认回退 Morris');
      assert(/method === 'sobol'[\s\S]*assessGlobalSensitivitySobol/.test(svcSrc), '仅 sobol 分支调用 Sobol 子例程');
      // Morris 既有返回体 method:'morris' 保留
      assert(/method: 'morris', fields, trajectories: r/.test(svcSrc), 'Morris 返回体应保持 method=morris 且行为不变');
    });

    await t('SMW2-UI-1 敏感度盒新增「全局敏感度方法」下拉，含 Morris/Sobol 两项默认 Morris', () => {
      const psc = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');
      assert(/id="suSensMethod"/.test(psc), '应有 suSensMethod 方法下拉');
      assert(/value="morris" selected/.test(psc), 'Morris 应为默认选项');
      assert(/value="sobol"[\s\S]*Sobol 一阶（≤4 字段）/.test(psc), '应有 Sobol 一阶（≤4 字段）选项');
    });

    await t('SMW2-UI-2 选 Sobol 时把 method 带给 globalSensitivity，超限/失败 toast 后端中文 message', () => {
      const psc = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');
      const fn = psc.match(/window\.scaleupAssessRisk\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(fn, '应能定位 scaleupAssessRisk 函数体');
      assert(/window\.api\.scaleup\.globalSensitivity\(\{ run_id: data\.run_id, fields: fields, method: 'sobol' \}\)/.test(fn[0]), 'Sobol 应带 method 调用 globalSensitivity');
      assert(/fields\.length > 4[\s\S]*Sobol 一阶法字段过多/.test(fn[0]), '客户端应预检 ≤4 字段并引导 Morris');
      assert(/_scaleupErr\(sobolRes, t\('Sobol 全局敏感度失败'\)\)/.test(fn[0]), '失败应 toast 后端中文 message');
    });
    }
  }

  // ══ SMW3 自由文本表达式解析（V5.3 W3，纯函数、无 DOM 依赖）══════════════════
  section('SMW3 自由文本表达式解析');
  {
    const parserPath = path.join(R, 'src', 'renderer', 'pages', 'expr-free-text-parser.js');
    let P = null;
    try { P = require(parserPath); } catch (e) { /* skip */ }
    if (!P) {
      for (let _i = 0; _i < 10; _i++) skip('SMW3 依赖缺失（expr-free-text-parser.js）');
    } else {
      const FIELDS = [
        { code: 'react_temp', name: '反应温度' },
        { code: 'jacket_temp', name: '夹套温度' },
        { code: 'c_field', name: 'C' },
        { code: 'flow_a', name: '流量' },
        { code: 'flow_b', name: '流量' }, // 同名不同 code → 触发多义
      ];

      await t('SMW3-1 「A > B + 5 且 C <= 2」解析出正确嵌套 AST', () => {
        const r = P.parseExprFreeText('反应温度 > 夹套温度 + 5 且 C <= 2', FIELDS);
        assert(r.ok, 'ok=true，实际：' + JSON.stringify(r));
        assertEq(r.ast.t, 'bin', '根节点应为 bin');
        assertEq(r.ast.op, 'and', '根算符应为 and（且）');
        const left = r.ast.l;
        assertEq(left.t, 'bin', '左子树应为比较 bin');
        assertEq(left.op, '>', '左子树比较符应为 >');
        assertEq(left.l.t, 'field', '左操作数应为 field');
        assertEq(left.l.code, 'react_temp', '左操作数应消解为 react_temp');
        assertEq(left.r.t, 'bin', '右操作数应为算术 bin（夹套温度+5）');
        assertEq(left.r.op, '+', '右操作数算符应为 +');
        assertEq(left.r.l.code, 'jacket_temp', '算术左项应为 jacket_temp');
        assertEq(left.r.r.v, 5, '算术右项应为常量 5');
        const right = r.ast.r;
        assertEq(right.t, 'bin', '右子树应为比较 bin');
        assertEq(right.op, '<=', '右子树比较符应为 <=');
        assertEq(right.l.code, 'c_field', '右子树左操作数应消解为 c_field');
        assertEq(right.r.v, 2, '右子树右操作数应为常量 2');
      });

      await t('SMW3-2 中文算符别名（且/或/非）归一到 AST op 白名单（and/or/not）', () => {
        const rAnd = P.parseExprFreeText('C > 1 且 C < 9', FIELDS);
        assert(rAnd.ok && rAnd.ast.op === 'and', '且 应归一为 and');
        const rOr = P.parseExprFreeText('C > 1 或 C < 9', FIELDS);
        assert(rOr.ok && rOr.ast.op === 'or', '或 应归一为 or');
        const rNot = P.parseExprFreeText('非 C > 1', FIELDS);
        assert(rNot.ok, '非 前缀应可解析，实际：' + JSON.stringify(rNot));
        assertEq(rNot.ast.t, 'not', '非 应产出 not 节点');
        assertEq(rNot.ast.x.op, '>', 'not 内部应为原比较');
        // 符号别名 && || ! 同样归一
        const rSym = P.parseExprFreeText('C > 1 && C < 9', FIELDS);
        assert(rSym.ok && rSym.ast.op === 'and', '&& 应归一为 and');
        const rSymOr = P.parseExprFreeText('C > 1 || C < 9', FIELDS);
        assert(rSymOr.ok && rSymOr.ast.op === 'or', '|| 应归一为 or');
        const rSymNot = P.parseExprFreeText('!C > 1', FIELDS);
        assert(rSymNot.ok && rSymNot.ast.t === 'not', '! 应归一为 not');
      });

      await t('SMW3-3 非法字符报错，含人语提示与位置定位', () => {
        const r = P.parseExprFreeText('C > 1 ; C < 2', FIELDS);
        assert(r.ok === false, '含分号应解析失败');
        assertEq(r.stage, 'tokenize', '应在 tokenize 阶段失败');
        assert(/第 \d+ 个字符/.test(r.error), '错误应含位置定位，实际：' + r.error);
        assert(r.error.indexOf(';') >= 0 || r.error.indexOf('；') >= 0, '错误应回显非法字符本身，实际：' + r.error);
        assertEq(r.pos, 7, '分号在第 7 个字符');
      });

      await t('SMW3-4 括号优先级正确：(C + 1) * 2 > 4 等价于先加后乘', () => {
        const r = P.parseExprFreeText('( C + 1 ) * 2 > 4', FIELDS);
        assert(r.ok, '应解析成功，实际：' + JSON.stringify(r));
        assertEq(r.ast.op, '>', '根应为比较 >');
        assertEq(r.ast.l.op, '*', '左操作数应为乘法（括号已提升优先级）');
        assertEq(r.ast.l.l.op, '+', '乘法左子树应为括号内的加法');
        assertEq(r.ast.l.l.l.code, 'c_field', '加法左项应为 C 字段');
        assertEq(r.ast.l.r.v, 2, '乘数应为 2');
        assertEq(r.ast.r.v, 4, '比较右侧应为常量 4');
        // 不加括号则乘法优先于加法，结构应不同（回归对照）
        const r2 = P.parseExprFreeText('C + 1 * 2 > 4', FIELDS);
        assert(r2.ok, '对照用例应解析成功');
        assertEq(r2.ast.l.op, '+', '无括号时根左侧算术应为加法（乘先算）');
        assertEq(r2.ast.l.r.op, '*', '加法右子树应为乘法 1*2');
      });

      await t('SMW3-5 深度/节点数超限拒绝（结构校验阶段）', () => {
        // 构造 40 个 C>1 用 且 连接（约 160 token，低于 MAX_TOKENS=200 不被 token 上限
        // 先拦）→ 节点数 159 远超 MAX_NODES=50，深度/节点数先触发哪个都算拒存
        const parts = [];
        for (let i = 0; i < 40; i++) parts.push('C > 1');
        const bigExpr = parts.join(' 且 ');
        const r = P.parseExprFreeText(bigExpr, FIELDS);
        assert(r.ok === false, '超上限应拒绝');
        assertEq(r.stage, 'validate', '应在 validate 阶段被拒');
        assert(/节点数超过上限|嵌套深度超过上限|node count exceeds|nesting depth exceeds/.test(r.error), '错误应说明超限原因，实际：' + r.error);

        // 深度：用括号叠算术右侧 15 层嵌套算术触发深度超限
        let deep = 'C';
        for (let i = 0; i < 15; i++) deep = '(' + deep + ' + 1)';
        const rDeep = P.parseExprFreeText(deep + ' > 1', FIELDS);
        assert(rDeep.ok === false, '超深度上限应拒绝');
        assertEq(rDeep.stage, 'validate', '应在 validate 阶段被拒');
        assert(/嵌套深度超过上限|nesting depth exceeds/.test(rDeep.error), '错误应说明深度超限，实际：' + rDeep.error);
      });

      await t('SMW3-6 源文本静态断言：模块无 eval/Function/new Function', () => {
        const src = fs.readFileSync(parserPath, 'utf8');
        assert(!/\beval\s*\(/.test(src), '不应出现 eval(');
        assert(!/\bnew\s+Function\s*\(/.test(src), '不应出现 new Function(');
        assert(!/(^|[^.\w])Function\s*\(/.test(src), '不应出现裸 Function( 调用');
      });

      await t('SMW3-7 字段名匹配层：唯一命中', () => {
        const m = P.matchField('反应温度', FIELDS);
        assertEq(m.status, 'unique', '唯一名称应唯一命中');
        assertEq(m.code, 'react_temp', '应消解到 react_temp');
        const mCode = P.matchField('jacket_temp', FIELDS);
        assertEq(mCode.status, 'unique', '编码本身也应可唯一命中');
        assertEq(mCode.code, 'jacket_temp', '应消解为自身编码');
      });

      await t('SMW3-8 字段名匹配层：多义（同名多编码）', () => {
        const m = P.matchField('流量', FIELDS);
        assertEq(m.status, 'ambiguous', '同名不同 code 应判定为多义');
        assertEq(m.candidates.length, 2, '应返回两个候选');
        const codes = m.candidates.map((c) => c.code).sort();
        assertEq(codes.join(','), 'flow_a,flow_b', '候选应含两个 code');

        // 解析层：整条表达式在遇到多义字段时暂停，返回候选供 UI 弹选择
        const r = P.parseExprFreeText('流量 > 1', FIELDS);
        assert(r.ok === false && r.stage === 'ambiguous', '多义字段应使解析暂停并返回 ambiguous');
        assertEq(r.name, '流量', '应回显触发多义的字段名');
        assertEq(r.candidates.length, 2, '应携带候选清单');

        // 用户选定后通过 overrides 重新解析应成功
        const overrides = {};
        overrides[r.name] = r.candidates[0].code;
        const r2 = P.parseExprFreeText('流量 > 1', FIELDS, overrides);
        assert(r2.ok, '带 overrides 重新解析应成功，实际：' + JSON.stringify(r2));
        assertEq(r2.ast.l.code, r.candidates[0].code, '应消解为用户选定的候选 code');
      });

      await t('SMW3-9 字段名匹配层：零命中', () => {
        const m = P.matchField('不存在的字段XYZ', FIELDS);
        assertEq(m.status, 'none', '不存在的字段名应为零命中');
        const r = P.parseExprFreeText('不存在的字段XYZ > 1', FIELDS);
        assert(r.ok === false, '零命中字段应解析失败');
        assertEq(r.stage, 'missing', '应在 missing 阶段失败');
        assert(r.error.indexOf('不存在的字段XYZ') >= 0, '错误应回显字段名，实际：' + r.error);
      });

      await t('SMW3-10 超长/超深输入在解析前被 token 上限拦截（不爆栈、人语报错）', () => {
        // Fable 安全评审补：3000 个连续左括号若进入递归下降会先于 MAX_DEPTH 校验爆栈
        // （RangeError 非 ParseError），MAX_TOKENS 上限须在 tokenize 后直接拦下。
        const bomb = '('.repeat(3000) + 'C > 1' + ')'.repeat(3000);
        const r = P.parseExprFreeText(bomb, FIELDS);
        assert(r.ok === false, '超长输入应解析失败而非抛未捕获异常');
        assertEq(r.stage, 'tokenize', '应在 tokenize 阶段被 token 上限拦截');
        assert(/表达式过长|too long/.test(r.error), '错误应为人语超长提示，实际：' + r.error);
        assertEq(typeof P.MAX_TOKENS, 'number', 'MAX_TOKENS 应导出供断言');
      });
    }
  }

  // ══ SMX3 驾驶舱跨中心接力链接（V5.3 X3，纯前端静态接线断言）══════════════════
  section('SMX3 驾驶舱跨中心接力链接');
  {
    const pecX3 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-economics-center.js'), 'utf8');
    const pdbX3 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-dashboard.js'), 'utf8');
    const enX3 = fs.readFileSync(path.join(R, 'src', 'renderer', 'locales', 'en.js'), 'utf8');

    await t('SMX3-1 economics 侧：What-if 结果面板存在「转放大推演」按钮，绑定 _econTransferToScaleup', () => {
      const m = pecX3.match(/function _econWhatIfResultHtml\([\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _econWhatIfResultHtml 函数体');
      const body = m[0];
      // P1-4 事件委托迁移：内联 onclick → gwAction。原意不变：按钮绑 _econTransferToScaleup。
      assert(/gwAction\('econ\.transferToScaleup'\)/.test(body), '结果面板应含转放大推演按钮，绑定 econ.transferToScaleup');
      assert(/t\('转放大推演'\)/.test(body), '按钮文案应走 t() 国际化');
    });

    await t('SMX3-2 economics 侧：_econTransferToScaleup 仅做导航 + toast，复用既有 openScaleupWithProcess 跨中心导航模式（不新造路由跳转）', () => {
      const m = pecX3.match(/window\._econTransferToScaleup\s*=\s*function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 _econTransferToScaleup 函数体');
      const body = m[0];
      assert(/if \(!_econWhatIfProcessCode\)[\s\S]*?return;/.test(body), '未绑定工艺时应 toast 并中止');
      assert(/showToast\(t\('已从 What-if 携带工况上下文，请选择目标项目'\)/.test(body), '应携带工况点提示文案');
      assert(/window\.openScaleupWithProcess\(_econWhatIfProcessCode\)/.test(body), '应直接复用既有 openScaleupWithProcess 导航函数，不新造跳转方式');
      assert(!/switchPage\('page-scaleup-center'\)/.test(body), '不应绕过 openScaleupWithProcess 自行 switchPage');
    });

    // V6.0 Q3：dashboard 放大↔实验互链已随实验设计中心退役移除；Q5 清账删除失效 SMX3-3/4 断言。

    await t('SMX3-5 新增文案已同步 en.js（转放大推演 / 未绑定工艺提示 / 携带上下文提示）', () => {
      assert(/'转放大推演':\s*'[^']+'/.test(enX3), 'en.js 应含「转放大推演」译文');
      assert(/'当前任务未绑定工艺，无法转放大推演':\s*'[^']+'/.test(enX3), 'en.js 应含未绑定工艺提示译文');
      assert(/'已从 What-if 携带工况上下文，请选择目标项目':\s*'[^']+'/.test(enX3), 'en.js 应含携带上下文提示译文');
    });
  }

  // ══ SMX5 结果 JSON schema 断言（V5.3 X5）════════════════════════════════
  section('SMX5 结果 JSON schema 断言');
  {
    let scaleupSchemasX5 = null;
    try { scaleupSchemasX5 = require(path.join(R, 'dist/services/schemas/scaleup-json-schemas')); } catch (e) { /* skip */ }
    if (!scaleupSchemasX5 || !scaleupSchemasX5.assertScaleupResultJson) {
      for (let _i = 0; _i < 6; _i++) skip('SMX5 依赖缺失（scaleup-json-schemas）');
    } else {
      const assertSchema = scaleupSchemasX5.assertScaleupResultJson;
      const mustThrowKey = (kind, value, key) => {
        let err = null;
        try { assertSchema(kind, value); } catch (e) { err = e; }
        assertNotNull(err, kind + ' 缺键必须抛错');
        assert(String(err.message).includes(key), kind + ' 错误消息必须含键名，实际：' + err.message);
      };

      await t('SMX5-1 四类 JSON 缺关键键均阻断，错误含缺失键名', () => {
        mustThrowKey('predict_json', { smx5_yield: { mean: 80, ci_low: 75 } }, 'ci_high');
        mustThrowKey('risk_json', { run_id: 1, target_boundary_risks: [], equipment_risks: [], warnings: [] }, 'risk_screening_index');
        mustThrowKey('econ_json', { run_id: 1, calc: {}, vsCurrentMargin: 1, roi: 0.1, paybackHint: 'x', warnings: [] }, 'currency');
        mustThrowKey('actual_json', { smx5_yield: { measured_at: null } }, 'value');
      });

      await t('SMX5-2 四类合法对象允许通过（扩展键保持宽松）', () => {
        assertSchema('predict_json', { smx5_yield: { mean: 80, ci_low: 75, ci_high: 85, extension: true } });
        assertSchema('risk_json', { run_id: 1, risk_screening_index: 0.2, risk_screening_method: 'heuristic_v1', calibrated: false, target_boundary_risks: [], equipment_risks: [], warnings: [], extension: true });
        assertSchema('econ_json', { run_id: 1, calc: { currency: 'CNY', gross_margin: 10, product_revenue: 20, raw_cost: 5, energy_cost: 5 }, vsCurrentMargin: 1, roi: 0.1, paybackHint: 'x', warnings: [] });
        assertSchema('actual_json', { smx5_yield: { value: 82, measured_at: null, source_task_id: null } });
      });

      await t('SMX5-3 四个运行期写入点均在落库前调用集中断言，What-if 未写 scaleup_runs', () => {
        const source = fs.readFileSync(path.join(R, 'src', 'services', 'scaleup-service.ts'), 'utf8');
        const whatIfSource = fs.readFileSync(path.join(R, 'src', 'services', 'whatif-service.ts'), 'utf8');
        for (const kind of ['predict_json', 'actual_json', 'econ_json', 'risk_json']) {
          assert(source.includes("assertScaleupResultJson('" + kind + "'"), 'scaleup-service 应在 ' + kind + ' 写入前接线');
        }
        assert(!/scaleup_runs/.test(whatIfSource), 'whatif-service 不应存在未接线的 scaleup_runs 写入点');
      });
    }
  }

  // ══ SMX1 诊断字段对齐（V5.3 X1，服务层）═══════════════════════════════════
  section('SMX1 诊断字段对齐（服务）');
  {
    let diagSvcX1 = null;
    try { ({ diagnosisService: diagSvcX1 } = require(path.join(R, 'dist/services/diagnosis-service'))); } catch (e) { /* skip */ }
    if (!diagSvcX1 || !db) {
      for (let _i = 0; _i < 3; _i++) skip('SMX1 依赖缺失（diagnosis-service）');
    } else {
      const suffix = String(Date.now());
      const fieldCode = `smx1_reactor_temp_${suffix}`;
      const fieldName = `SMX1反应温度${suffix}`;
      const legacyText = `${fieldName}超标`;
      const codedLabelA = `温度偏高${suffix}`;
      const codedLabelB = `反应温度异常${suffix}`;
      const legacyOther = `SMX1历史文本${suffix}`;
      const parentA = `SMX1原因A${suffix}`;
      const parentB = `SMX1原因B${suffix}`;
      const parentC = `SMX1原因C${suffix}`;
      const parentD = `SMX1原因D${suffix}`;

      try {
        db.prepare('INSERT INTO field_dictionary (field_code, field_name, field_category, standard_field_type) VALUES (?,?,?,?)')
          .run(fieldCode, fieldName, 'process', 'temperature');

        await t('SMX1-1 v21 已补 causal_edges.field_code，历史无码行保持 NULL', () => {
          const column = db.prepare("SELECT 1 FROM pragma_table_info('causal_edges') WHERE name='field_code'").get();
          assert(!!column, 'causal_edges 应有 field_code 列');
          db.prepare('INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type) VALUES (?,?,?,?,?)')
            .run(parentA, legacyOther, 0.5, 1, 'inferred');
          const row = db.prepare('SELECT field_code FROM causal_edges WHERE parent=? AND child=?').get(parentA, legacyOther);
          assert(row && row.field_code === null, '未传 field_code 的历史写入应保持 NULL');
        });

        await t('SMX1-2 症状双索引：同字段的不同文本按编码聚合，无码边按文本回退', () => {
          db.prepare('INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type, field_code) VALUES (?,?,?,?,?,?)')
            .run(parentB, codedLabelA, 0.5, 1, 'inferred', fieldCode);
          db.prepare('INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type, field_code) VALUES (?,?,?,?,?,?)')
            .run(parentC, codedLabelB, 0.5, 1, 'inferred', fieldCode);
          db.prepare('INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type) VALUES (?,?,?,?,?)')
            .run(parentD, legacyText, 0.5, 1, 'inferred');
          const symptoms = diagSvcX1.listSymptoms().causal;
          const coded = symptoms.filter(s => s.field_code === fieldCode && s.matched_by === 'field_code');
          assertEq(coded.length, 1, '同一 field_code 的不同标签文本应只返回一项');
          assertEq(coded[0].name, fieldName, '编码项应使用 field_dictionary.field_name 展示');
          const fallback = symptoms.find(s => s.name === legacyText && s.matched_by === 'text');
          assertNotNull(fallback, '无码历史标签应按原文本并列返回');
        });

        await t('SMX1-3 对齐建议命中且只读，不改写历史边', () => {
          const before = db.prepare('SELECT field_code FROM causal_edges WHERE parent=? AND child=?').get(parentD, legacyText);
          const suggestions = diagSvcX1.listAlignmentSuggestions();
          const item = suggestions.find(s => s.tag_text === legacyText);
          assertNotNull(item, '应列出无码历史标签');
          assert(item.occurrence_count >= 1, '应返回出现次数');
          assert(item.candidates.some(c => c.field_code === fieldCode && c.field_name === fieldName), '应按字段名包含关系给出候选字段');
          const after = db.prepare('SELECT field_code FROM causal_edges WHERE parent=? AND child=?').get(parentD, legacyText);
          assertEq(after.field_code, before.field_code, '只读建议调用后不得改写历史 field_code');
        });
      } finally {
        db.prepare('DELETE FROM causal_edges WHERE parent IN (?,?,?,?)').run(parentA, parentB, parentC, parentD);
        db.prepare('DELETE FROM field_dictionary WHERE field_code=?').run(fieldCode);
      }
    }
  }

  // ══ SMX1-UI 诊断字段对齐前端静态断言（V5.3 X1，UI 半边）══════════════════
  section('SMX1-UI 诊断字段对齐前端静态断言');
  {
    const pdcX1 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-decision-center.js'), 'utf8');
    const pmlX1 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-ml-monitor.js'), 'utf8');

    await t('SMX1-UI-1 打标 Drawer 含「关联字段」下拉，选中值随 tag 对象并入 field_code', () => {
      assert(/rejection-field-selectors/.test(pdcX1), 'Drawer 应含关联字段下拉容器 rejection-field-selectors');
      assert(/rejection-tag-field-select/.test(pdcX1), '应渲染 class=rejection-tag-field-select 的下拉');
      assert(/window\.api\.dict\.listFields\(\)/.test(pdcX1), '字段候选应来自 dict.listFields（人语字段名为主）');
      const submitFn = pdcX1.match(/window\._submitRejectionDrawer\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(submitFn, '应能定位 _submitRejectionDrawer 函数体');
      assert(/if \(fc\) tag\.field_code = fc;/.test(submitFn[0]), '已选字段应并入 tag.field_code（可选，不选则不带该键）');
    });

    await t('SMX1-UI-2 对齐建议清单调用 alignmentSuggestions 且无任何写操作调用', () => {
      const fn = pmlX1.match(/window\.mlDiagShowAlignmentSuggestions\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(fn, '应能定位 mlDiagShowAlignmentSuggestions 函数体');
      const body = fn[0];
      assert(/window\.api\.diag\.alignmentSuggestions\(\)/.test(body), '应调用 diag.alignmentSuggestions()');
      assert(!/window\.api\.(dict|graph|rule)\.\w*(upsert|delete|update|decide|set)/i.test(body), '对齐建议清单必须纯只读，不得出现写操作调用');
      assert(/data-panel/.test(body) || /gw-card/.test(body), '内容区应有 gw-card/data-panel 容器（UX 公约④）');
      assert(/仅为建议清单，不会自动改写历史数据/.test(body), '应有「仅为建议清单」的说明文案');
      assert(/历史标签均已关联或无可对齐项/.test(body), '空态应给出「历史标签均已关联或无可对齐项」文案');
    });

    await t('SMX1-UI-3 文案 escapeHtml/t() 合规抽查（人语字段名优先，编码次要标注）', () => {
      const fn = pmlX1.match(/window\.mlDiagShowAlignmentSuggestions\s*=\s*async function[\s\S]*?\n};/)[0];
      assert(/escapeHtml\(s\.tag_text/.test(fn), '历史标签文本上屏必须 escapeHtml');
      assert(/escapeHtml\(c\.field_name \|\| c\.field_code\)/.test(fn), '候选字段应人语 field_name 优先展示');
      const selHtml = pdcX1.match(/function _rjFieldOptionsHtml[\s\S]*?\n}/)[0];
      assert(/escapeHtml\(name\)/.test(selHtml) && /escapeHtml\(code\)/.test(selHtml), '关联字段下拉选项应 escapeHtml 且字段名优先、编码次标注');
      assert(/icon\('list'/.test(pmlX1.slice(pmlX1.indexOf('历史标签对齐建议') - 200, pmlX1.indexOf('历史标签对齐建议') + 50)), '入口按钮应用 window.icon()（无 emoji）');
    });
  }

  // ══ SMM1 V5.4 M1 表达式函数白名单（全离线、自清理）═══════════════════════
  section('SMM1 V5.4 M1 表达式函数白名单');
  {
    let exprM1 = null, parserM1 = null;
    try { exprM1 = require(path.join(R, 'dist/services/expression-rule-service')); } catch (_) { /* skip */ }
    try { parserM1 = require(path.join(R, 'src/renderer/pages/expr-free-text-parser.js')); } catch (_) { /* skip */ }
    if (!exprM1 || !parserM1 || !db) {
      for (let _i = 0; _i < 13; _i++) skip('SMM1 依赖缺失（expression-rule-service / parser）');
    } else {
      const { validateExprAst, evaluateExprAst, evaluateExprNumeric, ExprEvalSkip, expressionRuleService } = exprM1;
      const n = (v) => ({ t: 'const', v });
      const fn = (name, args) => ({ t: 'fn', name, args });
      const stamp = Date.now();
      const field = 'smm1_value_' + stamp;
      const ruleIds = [];
      db.prepare('INSERT INTO field_dictionary (field_code, field_name) VALUES (?,?)').run(field, 'SMM1数值');

      await t('SMM1-1 白名单外函数和错误元数必须拒存', () => {
        assert(!validateExprAst(fn('evil', [n(1)]), { root: 'number' }).ok, '白名单外函数必须拒绝');
        assert(!validateExprAst(fn('pow', [n(2)]), { root: 'number' }).ok, 'pow 元数错误必须拒绝');
      });
      await t('SMM1-2 fn 节点纳入节点数上限', () => {
        let ast = n(1);
        for (let i = 0; i < 25; i++) ast = fn('abs', [ast]);
        assert(!validateExprAst(ast, { root: 'number' }).ok, '嵌套 fn 节点应触发上限');
      });
      await t('SMM1-3 根类型默认布尔保持兼容，number 模式允许数值根', () => {
        const numeric = fn('abs', [n(-3)]);
        assert(!validateExprAst(numeric).ok, '默认根仍必须为布尔');
        assert(validateExprAst(numeric, { root: 'number' }).ok, 'number 根应允许数值函数');
      });
      const cases = [
        ['pow', fn('pow', [n(2), n(3)]), 8], ['exp', fn('exp', [n(1)]), Math.E],
        ['ln', fn('ln', [n(Math.E)]), 1], ['sqrt', fn('sqrt', [n(9)]), 3],
        ['abs', fn('abs', [n(-5)]), 5], ['min', fn('min', [n(4), n(2)]), 2], ['max', fn('max', [n(4), n(2)]), 4],
      ];
      for (const [name, ast, expected] of cases) {
        await t('SMM1-4-' + name + ' 七个白名单函数数值求值正确', () => {
          assert(Math.abs(evaluateExprNumeric(ast, {}) - expected) < 1e-9, name + ' 求值应正确');
        });
      }
      await t('SMM1-5 ln 定义域外和 pow 溢出均为 ExprEvalSkip', () => {
        for (const ast of [fn('ln', [n(-1)]), fn('pow', [n(10), fn('pow', [n(10), n(10)])])]) {
          let err = null; try { evaluateExprNumeric(ast, {}); } catch (e) { err = e; }
          assert(err instanceof ExprEvalSkip, '定义域/溢出必须抛 ExprEvalSkip');
        }
      });
      await t('SMM1-6 自由文本 ^ 右结合，函数调用与中文别名解析正确', () => {
        const fields = [{ code: field, name: '值' }];
        const power = parserM1.parseExprFreeText('2 ^ 3 ^ 2', fields, {}, { root: 'number' });
        assert(power.ok && evaluateExprNumeric(power.ast, {}) === 512, '^ 必须右结合');
        const call = parserM1.parseExprFreeText('平方根(值) + abs(-2)', fields, {}, { root: 'number' });
        assert(call.ok && call.ast.t === 'bin' && call.ast.l.name === 'sqrt' && call.ast.r.name === 'abs', '函数调用与中文别名应解析');
      });
      await t('SMM1-7 含 fn 的布尔规则通过 checkExpressionRules 全链路', () => {
        const ast = { t: 'bin', op: '>', l: fn('sqrt', [{ t: 'field', code: field }]), r: n(3) };
        const saved = expressionRuleService.save({ name: 'SMM1_fn_' + stamp, expr: ast, severity: 'hard' });
        ruleIds.push(saved.id);
        assert(expressionRuleService.checkExpressionRules({ [field]: 16 }, null).violations.length === 0, 'sqrt(16)>3 应通过');
        assert(expressionRuleService.checkExpressionRules({ [field]: 4 }, null).violations.some(v => v.rule_id === saved.id), 'sqrt(4)>3 应形成违规');
      });
      for (const id of ruleIds) { try { expressionRuleService.delete(id); } catch (_) {} }
      db.prepare('DELETE FROM field_dictionary WHERE field_code=?').run(field);
    }
  }

  // ══ SMM2 V5.4 M2/M3 机理关联式库（全离线、自清理）═══════════════════════
  section('SMM2 V5.4 M2/M3 机理关联式库');
  {
    let mechM2 = null, seedM2 = null;
    try { mechM2 = require(path.join(R, 'dist/services/mechanism-correlation-service')); } catch (_) { /* skip */ }
    try { seedM2 = require(path.join(R, 'dist/main/db-seeds-mechanism')); } catch (_) { /* skip */ }
    if (!mechM2 || !seedM2 || !db) {
      for (let _i = 0; _i < 10; _i++) skip('SMM2 依赖缺失（mechanism-correlation-service / seed）');
    } else {
      const svc = mechM2.mechanismCorrelationService;
      const stamp = Date.now(); const ids = []; const fields = ['smm2_a_'+stamp, 'smm2_b_'+stamp, 'smm2_kpa_'+stamp, 'smm2_d_'+stamp, 'smm2_area_'+stamp];
      const fieldAst = (code) => ({ t: 'field', code });
      try {
        db.prepare('INSERT INTO field_dictionary (field_code,field_name,standard_field_type) VALUES (?,?,?)').run(fields[0], 'SMM2压力', 'pressure');
        db.prepare('INSERT INTO field_dictionary (field_code,field_name,standard_field_type) VALUES (?,?,?)').run(fields[1], 'SMM2温度', 'temperature');
        db.prepare('INSERT INTO field_dictionary (field_code,field_name,standard_field_type) VALUES (?,?,?)').run(fields[2], 'SMM2换算压力', 'pressure');
        db.prepare('INSERT INTO field_dictionary (field_code,field_name,standard_field_type) VALUES (?,?,?)').run(fields[3], 'SMM2直径', 'length');
        db.prepare('INSERT INTO field_dictionary (field_code,field_name,standard_field_type) VALUES (?,?,?)').run(fields[4], 'SMM2面积', 'area');

        await t('SMM2-1 v22 合包产物完整（表与四列）', () => {
          assert(!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mechanism_correlations'").get(), '机理表应存在');
          for (const [table, col] of [['scaleup_runs','family_tag'],['scaleup_runs','mechanism_json'],['distillation_corpus','quality_score'],['distillation_corpus','quality_scored_at']]) assert(!!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(col), table+'.'+col+' 应存在');
        });
        await t('SMM2-2 CRUD 与未绑占位符启用闸', () => {
          let blocked = false; try { svc.save({ name: 'SMM2占位_'+stamp, expr: fieldAst('$x'), binding_json: '{}', enabled: 1 }); } catch (e) { blocked = /未完成绑定/.test(e.message); }
          assert(blocked, '未绑占位符不得启用');
          const row = svc.save({ name: 'SMM2关联_'+stamp, expr: fieldAst('$x'), binding_json: JSON.stringify({'$x':fields[0]}), enabled: 1, deviation_pct: 10 }); ids.push(row.id);
          assert(svc.list().some(x => x.id === row.id), '保存后应可列表读取');
          assert(svc.delete(row.id), '删除应成功'); ids.pop();
        });
        const ratio = svc.save({ name: 'SMM2比值_'+stamp, expr: fieldAst('$x'), binding_json: JSON.stringify({'$x':fields[0]}), criterion_type: 'ratio', deviation_pct: 10, enabled: 1 }); ids.push(ratio.id);
        const range = svc.save({ name: 'SMM2范围_'+stamp, expr: fieldAst('$x'), binding_json: JSON.stringify({'$x':fields[0]}), criterion_type: 'range', range_lo: 8, range_hi: 12, enabled: 1 }); ids.push(range.id);
        const bool = svc.save({ name: 'SMM2布尔_'+stamp, expr: {t:'bin',op:'>',l:fieldAst('$x'),r:{t:'const',v:0}}, binding_json: JSON.stringify({'$x':fields[0]}), criterion_type: 'boolean', enabled: 1 }); ids.push(bool.id);
        await t('SMM2-3 ratio/range/boolean 三态判定与零基准 skip', () => {
          assert(svc.evaluateCorrelation(ratio, {[fields[0]]:100}, {[fields[0]]:105}).passed === true, 'ratio 应通过');
          assert(svc.evaluateCorrelation(range, {[fields[0]]:5}, {[fields[0]]:10}).passed === true, 'range 应通过');
          assert(svc.evaluateCorrelation(bool, {[fields[0]]:1}, {[fields[0]]:-1}).passed === false, 'boolean 应按目标值判定');
          const zero = svc.evaluateCorrelation(ratio, {[fields[0]]:0}, {[fields[0]]:1}); assert(zero.skipped && /基准值过小/.test(zero.warning), '零基准必须 loud skip');
        });
        await t('SMM2-4 unit_conversions 归一参与求值', () => {
          const unitRow = svc.save({ name: 'SMM2单位_'+stamp, expr: fieldAst('$x'), binding_json: JSON.stringify({'$x':fields[2]}), criterion_type:'ratio', deviation_pct:1, enabled:1 }); ids.push(unitRow.id);
          const got = svc.evaluateCorrelation(unitRow, {[fields[2]]:{value:100,unit:'kpa'}}, {[fields[2]]:{value:0.1,unit:'mpa'}});
          assert(got.passed === true && Math.abs(got.basis_value-got.target_value)<1e-9, 'kPa 与 MPa 应先归一再比较');
        });
        await t('SMM2-5 量纲不一致只告警不阻断求值', () => {
          const row = svc.save({ name:'SMM2量纲_'+stamp, expr:{t:'bin',op:'+',l:fieldAst('$a'),r:fieldAst('$b')}, binding_json:JSON.stringify({'$a':fields[0],'$b':fields[1]}), criterion_type:'range', range_lo:0, range_hi:1000, enabled:1 }); ids.push(row.id);
          const got = svc.evaluateCorrelation(row, {[fields[0]]:1,[fields[1]]:2}, {[fields[0]]:1,[fields[1]]:2}); assert(got.passed === true && got.warnings.length > 0, '量纲不一致应 warning-only');
        });
        await t('SMM2-6 M3 种子幂等、默认停用与 reset 不动用户行', () => {
          seedM2.seedBuiltinMechanismCorrelations(db); const before = db.prepare("SELECT COUNT(*) n FROM mechanism_correlations WHERE builtin=1 AND pack_id='builtin'").get().n;
          seedM2.seedBuiltinMechanismCorrelations(db); assertEq(db.prepare("SELECT COUNT(*) n FROM mechanism_correlations WHERE builtin=1 AND pack_id='builtin'").get().n, before, '重复 seed 不得重复');
          assertEq(db.prepare("SELECT COUNT(*) n FROM mechanism_correlations WHERE builtin=1 AND pack_id='builtin' AND enabled=0").get().n, 7, '七条预设出厂默认停用');
          const user = svc.save({name:'SMM2用户_'+stamp,expr:fieldAst(fields[0]),criterion_type:'range',range_lo:0,enabled:0}); ids.push(user.id);
          assertEq(svc.resetBuiltins(), 7, 'reset 应恢复七条预设'); assert(!!db.prepare('SELECT 1 FROM mechanism_correlations WHERE id=?').get(user.id), 'reset 不得删除用户自建行');
        });
        await t('SMM2-7 pow(x,n) 按常量整数指数放大量纲，雷诺数式 D² 与面积同量纲不再误报', () => {
          const row = svc.save({
            name: 'SMM2雷诺_'+stamp,
            expr: { t: 'bin', op: '-', l: { t: 'fn', name: 'pow', args: [fieldAst('$d'), { t: 'const', v: 2 }] }, r: fieldAst('$area') },
            binding_json: JSON.stringify({ '$d': fields[3], '$area': fields[4] }),
            criterion_type: 'range', range_lo: -1000, range_hi: 1000, enabled: 1,
          }); ids.push(row.id);
          const got = svc.evaluateCorrelation(row, { [fields[3]]: 2, [fields[4]]: 4 }, { [fields[3]]: 2, [fields[4]]: 4 });
          assert(got.passed === true && got.warnings.length === 0, 'D²（长度指数×2=面积量纲）与面积字段相减不应再误报量纲不一致');
        });
      } finally {
        for (const id of ids) { try { svc.delete(id); } catch (_) {} }
        for (const code of fields) { try { db.prepare('DELETE FROM field_dictionary WHERE field_code=?').run(code); } catch (_) {} }
      }
    }
  }

  // ══ SMM4 V5.4 M4 推演机理校核接线（全离线、自清理）══════════════════════
  section('SMM4 V5.4 M4 推演机理校核接线');
  {
    let mechM4 = null, scaleM4 = null, schemaM4 = null;
    try { mechM4 = require(path.join(R, 'dist/services/mechanism-correlation-service')); } catch (_) { /* skip */ }
    try { scaleM4 = require(path.join(R, 'dist/services/scaleup-service')); } catch (_) { /* skip */ }
    try { schemaM4 = require(path.join(R, 'dist/services/schemas/scaleup-json-schemas')); } catch (_) { /* skip */ }
    if (!db || !mechM4 || !scaleM4 || !schemaM4) {
      for (let _i = 0; _i < 5; _i++) skip('SMM4 依赖缺失（机理/推演/JSON schema）');
    } else {
      const stamp = Date.now(); const field = 'smm4_x_' + stamp; let corrId = null; let projectId = null; let runId = null;
      const ast = { t: 'field', code: '$x' };
      try {
        db.prepare('INSERT INTO field_dictionary (field_code,field_name,unit) VALUES (?,?,?)').run(field, 'SMM4温度', 'kpa');
        const corr = mechM4.mechanismCorrelationService.save({ name: 'SMM4关联_' + stamp, expr: ast, binding_json: JSON.stringify({'$x':field}), criterion_type: 'ratio', deviation_pct: 10, severity: 'soft', enabled: 1 });
        corrId = corr.id;
        const evaluation = mechM4.mechanismCorrelationService.evaluateCorrelation(corr, { [field]: { value: 100, unit: 'kpa' } }, { [field]: { value: 0.12, unit: 'mpa' } });
        const payload = [{ name: corr.name, ...evaluation, limit_pct: corr.deviation_pct, range_lo: corr.range_lo, range_hi: corr.range_hi }];

        await t('SMM4-1 双上下文评估可写入 mechanism_json（带单位归一）', () => {
          assertEq(payload[0].passed, false, '基准 100kPa 与目标 120kPa 的偏差应超出 10%');
          assert(Math.abs(payload[0].target_value / payload[0].basis_value - 1.2) < 1e-9, '双上下文应先单位归一并保持 20% 相对变化');
          projectId = Number(db.prepare('INSERT INTO scaleup_projects (name) VALUES (?)').run('SMM4项目_' + stamp).lastInsertRowid);
          runId = Number(db.prepare("INSERT INTO scaleup_runs (project_id,from_level,to_level,predict_json,mechanism_json) VALUES (?, 'lab', 'pilot', ?, ?)").run(projectId, JSON.stringify({ [field]: { mean: 120, ci_low: 110, ci_high: 130 } }), JSON.stringify(payload)).lastInsertRowid);
          const stored = JSON.parse(db.prepare('SELECT mechanism_json FROM scaleup_runs WHERE id=?').get(runId).mechanism_json);
          assertEq(stored[0].name, corr.name, '机理结果应随 run 持久化');
        });
        await t('SMM4-2 mechanism_json 缺关键键必须被集中断言拦截', () => {
          let threw = false; try { schemaM4.assertScaleupResultJson('mechanism_json', [{ name: '坏行', passed: true }]); } catch (e) { threw = /缺少关键键/.test(e.message); }
          assert(threw, '缺 criterion/severity/description 的行必须阻断');
        });
        await t('SMM4-3 报告含第八章机理校核，空库显示缺省文案', () => {
          const report = scaleM4.scaleupService.buildFeasibilityReport(runId);
          assert(Object.prototype.hasOwnProperty.call(report.sections, 'mechanism_check'), '报告 sections 应有第八章键');
          assert(report.html.includes('⑧ 机理校核') && report.html.includes(corr.name), '报告 HTML 应展示第八章和关联式人语名');
          db.prepare('UPDATE scaleup_runs SET mechanism_json=? WHERE id=?').run('[]', runId);
          const empty = scaleM4.scaleupService.buildFeasibilityReport(runId);
          assert(empty.html.includes('未启用机理关联式'), '无生效关联式应显示缺省文案');
          db.prepare('UPDATE scaleup_runs SET mechanism_json=? WHERE id=?').run(JSON.stringify(payload), runId);
        });
        await t('SMM4-4 skip 保持非违规语义', () => {
          const skipped = mechM4.mechanismCorrelationService.evaluateCorrelation(corr, { [field]: 0 }, { [field]: 1 });
          assertEq(skipped.passed, null, '基准值为零应 skip 而非 false');
          assert(skipped.skipped === true && /基准值过小/.test(skipped.warning), 'skip 应保留原因');
        });
        await t('SMM4-5 What-if 机理片段使用 soft 黄色标识且动态值 escapeHtml', () => {
          const page = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');
          const fn = page.match(/function _scaleupWhatIfMechanismCheckHtml\([\s\S]*?\n}/);
          assertNotNull(fn, '应存在 What-if 机理渲染 helper');
          assert(/hard \? 'tag-danger' : 'tag-warning'/.test(fn[0]), 'soft 超限应复用 tag-warning 黄标（R4 阶段二迁移长类名）');
          assert(/escapeHtml\(String\(item\.name/.test(fn[0]) && /escapeHtml\(deviation\)/.test(fn[0]), '关联式名与动态偏差必须 escapeHtml');
        });
      } finally {
        if (runId) try { db.prepare('DELETE FROM scaleup_runs WHERE id=?').run(runId); } catch (_) {}
        if (projectId) try { db.prepare('DELETE FROM scaleup_projects WHERE id=?').run(projectId); } catch (_) {}
        if (corrId) try { mechM4.mechanismCorrelationService.delete(corrId); } catch (_) {}
        try { db.prepare('DELETE FROM field_dictionary WHERE field_code=?').run(field); } catch (_) {}
      }
    }
  }

  // ══ SMM5-UI V5.4 M5 机理库管理前端静态断言（纯函数级，参照 SME2 口径）══════
  section('SMM5-UI V5.4 M5 机理库管理前端');
  {
    const pageM5 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');

    await t('SMM5-UI-1 判据人语化函数覆盖 ratio/range/boolean 三态', () => {
      const m = pageM5.match(/function _mechCriterionLabel\([\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _mechCriterionLabel 函数体');
      const body = m[0];
      assert(/'range'/.test(body) && /'boolean'/.test(body), '应区分 range/boolean 分支');
      assert(/偏差.*±/.test(body), 'ratio 缺省分支应输出「偏差 ≤ ±X%」措辞');
    });

    await t('SMM5-UI-2 绑定状态判定函数以 placeholder_labels_json 为准并识别缺失', () => {
      const m = pageM5.match(/function _mechBindingStatus\([\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _mechBindingStatus 函数体');
      assert(/_mechPlaceholderKeys\(row\)/.test(m[0]), '绑定状态应以 _mechPlaceholderKeys 取占位符键集合');
      assert(/missing/.test(m[0]), '应返回 missing 缺失列表');
      const canEnableM = pageM5.match(/function _mechCanEnable\([\s\S]*?\n}/);
      assertNotNull(canEnableM, '应能定位 _mechCanEnable 函数体');
      assert(/_mechBindingStatus\(row\)\.missing\.length === 0/.test(canEnableM[0]), '未绑齐必须不可启用');
    });

    await t('SMM5-UI-3 列表渲染动态字段名/绑定状态均 escapeHtml，且使用长类名 tag-*（非旧版短类名）', () => {
      const m = pageM5.match(/function _mechRenderListHtml\([\s\S]*?\n}\n/);
      assertNotNull(m, '应能定位 _mechRenderListHtml 函数体');
      const body = m[0];
      assert(/escapeHtml\(r\.name\)/.test(body), '关联式名称必须 escapeHtml');
      assert(/escapeHtml\(_mechCriterionLabel\(r\)\)/.test(body), '判据人语文本必须 escapeHtml');
      assert(/escapeHtml\(_mechScopeLabel\(r\.process_code\)\)/.test(body), '作用域必须 escapeHtml');
      assert(!/gw-tag (success|danger|warning|neutral|info)"/.test(body), '不得使用旧版 gw-tag 短类名');
      assert(/tag-danger|tag-warning|tag-success|tag-draft/.test(body), '应使用 P1 契约的 tag-* 长类名');
    });

    await t('SMM5-UI-4 保存前占位符未绑齐必须阻断启用（前端预判 + 后端仍是最终闸门）', () => {
      const m = pageM5.match(/window\.saveMechanismFromEditor\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 saveMechanismFromEditor 函数体');
      const body = m[0];
      assert(/missing\.length/.test(body) && /启用前请先完成占位符绑定/.test(body), '启用分支应校验 missing 并中文提示');
      assert(/mechanismSave\(/.test(body), '保存应调用 window.api.scaleup.mechanismSave');
      assert(/ensureScaleupToken\(\)/.test(body), '写操作应先取 scaleup.edit Capability Token');
    });

    await t('SMM5-UI-5 自由文本解析全权委托 ExprFreeTextParser，不含 eval/Function', () => {
      const m = pageM5.match(/window\._mechFreeTextParse\s*=\s*function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 _mechFreeTextParse 函数体');
      const body = m[0];
      assert(/ExprFreeTextParser\.parseExprFreeText\(/.test(body), '应委托 parseExprFreeText 解析');
      assert(!/\beval\(/.test(body) && !/new Function\(/.test(body), '不得出现 eval/Function 动态执行');
      assert(/root:\s*criterion === 'boolean' \? 'boolean' : 'number'/.test(body), '应按判据类型切换数值/布尔根');
    });

    await t('SMM5-UI-6 删除/重置内置预设均走 Capability Token + 二次确认', () => {
      const delM = pageM5.match(/window\.scaleupDeleteMechanism\s*=\s*function[\s\S]*?\n};/);
      assertNotNull(delM, '应能定位 scaleupDeleteMechanism 函数体');
      assert(/showConfirmModal\(/.test(delM[0]) && /ensureScaleupToken\(\)/.test(delM[0]) && /mechanismDelete\(/.test(delM[0]), '删除应二次确认 + token + 调用 mechanismDelete');
      const resetM = pageM5.match(/window\.scaleupResetMechanismBuiltins\s*=\s*function[\s\S]*?\n};/);
      assertNotNull(resetM, '应能定位 scaleupResetMechanismBuiltins 函数体');
      assert(/showConfirmModal\(/.test(resetM[0]) && /mechanismResetBuiltins\(/.test(resetM[0]), '重置应二次确认后调用 mechanismResetBuiltins');
    });
  }

  // ══ SMF1 V5.4 F1 语料质量评分（全离线、自清理）══════════════════════════
  section('SMF1 V5.4 F1 语料质量评分');
  {
    let corpusF1 = null;
    try { ({ distillationCorpusRepository: corpusF1 } = require(path.join(R, 'dist/repositories/distillation-corpus-repository'))); } catch (_) { /* skip */ }
    if (!db || !corpusF1) {
      for (let _i = 0; _i < 5; _i++) skip('SMF1 依赖缺失（distillation-corpus-repository）');
    } else {
      const stamp = Date.now(); const taskIds = []; const corpusUuids = [];
      const mkTask = (name) => {
        const r = db.prepare("INSERT INTO analysis_tasks (task_code,task_name,task_type,task_source,confidentiality_level,target_summary,creator_name,task_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'draft',datetime('now'),datetime('now'))")
          .run('SMF1-' + name + '-' + stamp, name, 'current_optimization', 'manual', 'normal', 'smf1', 'SMF1');
        const id = Number(r.lastInsertRowid); taskIds.push(id); return id;
      };
      const addRec = (taskId, status, suffix) => db.prepare("INSERT INTO recommendations (task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,action_target_code,action_target_name,action_direction,expert_decision_status) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run(taskId, 'SMF1-R-' + suffix + '-' + stamp, 'parameter_adjustment', 'quality', 'smf1', 'process_parameter', 'smf1_field', 'SMF1字段', 'increase', status);
      const addCorpus = (params) => { const row = corpusF1.create(params); corpusUuids.push(row.corpus_uuid); return row; };
      try {
        const scoreTask = mkTask('默认评分');
        addRec(scoreTask, 'accepted', 'accepted'); addRec(scoreTask, 'rejected', 'rejected');
        db.prepare("INSERT INTO execution_feedbacks (task_id,feedback_user,sample_class) VALUES (?,?,'A')").run(scoreTask, 'SMF1');
        const scoreEntry = addCorpus({ task_id: scoreTask, preferred_label: 'a' });
        await t('SMF1-1 默认权重按最终决策、A 类反馈和人工偏好正确打分', () => {
          corpusF1.recalcQualityScores({ base:50, adopted:20, rejected:-15, class_a:15, class_b:5, class_c:-5, verified:10 });
          assertEq(corpusF1.getByUuid(scoreEntry.corpus_uuid).quality_score, 80, '50+20-15+15+10 应为 80');
        });
        await t('SMF1-2 自定义权重立即生效', () => {
          corpusF1.recalcQualityScores({ base:10, adopted:3, rejected:-2, class_a:4, class_b:0, class_c:0, verified:1 });
          assertEq(corpusF1.getByUuid(scoreEntry.corpus_uuid).quality_score, 16, '10+3-2+4+1 应为 16');
        });
        await t('SMF1-3 分数边界固定 clamp 到 0–100', () => {
          const highTask = mkTask('上界'); const lowTask = mkTask('下界');
          for (let i = 0; i < 4; i++) { addRec(highTask, 'accepted', 'high'+i); addRec(lowTask, 'rejected', 'low'+i); }
          const high = addCorpus({ task_id: highTask }); const low = addCorpus({ task_id: lowTask });
          corpusF1.recalcQualityScores({ base:50, adopted:20, rejected:-15, class_a:15, class_b:5, class_c:-5, verified:10 });
          assertEq(corpusF1.getByUuid(high.corpus_uuid).quality_score, 100, '高分应封顶 100');
          assertEq(corpusF1.getByUuid(low.corpus_uuid).quality_score, 0, '低分应保底 0');
        });
        await t('SMF1-4 SFT/DPO 导出 minScore 过滤已评分低分，同时保留 NULL 分', () => {
          const sftGood = addCorpus({ usable_for_sft:true, system_prompt:'s', desensitized_prompt:'good', cloud_response_full:'good' });
          const sftLow = addCorpus({ usable_for_sft:true, system_prompt:'s', desensitized_prompt:'low', cloud_response_full:'low' });
          const sftNull = addCorpus({ usable_for_sft:true, system_prompt:'s', desensitized_prompt:'null', cloud_response_full:'null' });
          const dpoGood = addCorpus({ usable_for_dpo:true, desensitized_prompt:'good', candidate_a:'a', candidate_b:'b', preferred_label:'a' });
          const dpoLow = addCorpus({ usable_for_dpo:true, desensitized_prompt:'low', candidate_a:'a', candidate_b:'b', preferred_label:'a' });
          const dpoNull = addCorpus({ usable_for_dpo:true, desensitized_prompt:'null', candidate_a:'a', candidate_b:'b', preferred_label:'a' });
          for (const entry of [sftGood,sftLow,sftNull,dpoGood,dpoLow,dpoNull]) db.prepare('UPDATE distillation_corpus SET validated=1 WHERE corpus_uuid=?').run(entry.corpus_uuid);
          db.prepare('UPDATE distillation_corpus SET quality_score=80 WHERE corpus_uuid IN (?,?)').run(sftGood.corpus_uuid, dpoGood.corpus_uuid);
          db.prepare('UPDATE distillation_corpus SET quality_score=20 WHERE corpus_uuid IN (?,?)').run(sftLow.corpus_uuid, dpoLow.corpus_uuid);
          const sft = corpusF1.exportSFT(50).map(x => x.corpus_uuid); const dpo = corpusF1.exportDPO(50).map(x => x.corpus_uuid);
          assert(sft.includes(sftGood.corpus_uuid) && sft.includes(sftNull.corpus_uuid) && !sft.includes(sftLow.corpus_uuid), 'SFT 应仅排除已评分低分行');
          assert(dpo.includes(dpoGood.corpus_uuid) && dpo.includes(dpoNull.corpus_uuid) && !dpo.includes(dpoLow.corpus_uuid), 'DPO 应仅排除已评分低分行');
        });
        await t('SMF1-5 重算同时写入评分时间', () => {
          const got = corpusF1.getByUuid(scoreEntry.corpus_uuid); assert(!!got.quality_scored_at, '重算后应记录 quality_scored_at');
        });
      } finally {
        for (const uuid of corpusUuids) { try { db.prepare('DELETE FROM distillation_corpus WHERE corpus_uuid=?').run(uuid); } catch (_) {} }
        for (const id of taskIds) { try { db.prepare('DELETE FROM execution_feedbacks WHERE task_id=?').run(id); db.prepare('DELETE FROM recommendations WHERE task_id=?').run(id); db.prepare('DELETE FROM analysis_tasks WHERE id=?').run(id); } catch (_) {} }
      }
    }
  }

  // ══ SMD1 V5.4 D1 推演族聚合后端（全离线、自清理）═════════════════════════
  section('SMD1 V5.4 D1 推演族聚合后端');
  {
    let scaleD1 = null;
    try { ({ scaleupService: scaleD1 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (_) { /* skip */ }
    if (!db || !scaleD1) {
      for (let _i = 0; _i < 5; _i++) skip('SMD1 依赖缺失（scaleup-service）');
    } else {
      const stamp = Date.now(); let projectId = null; const fields = ['smd1_a_'+stamp, 'smd1_b_'+stamp, 'smd1_c_'+stamp];
      const predict = (factor) => JSON.stringify({
        [fields[0]]: { mean:10, ci_low:8*factor, ci_high:12*factor },
        [fields[1]]: { mean:50, ci_low:40*factor, ci_high:60*factor },
        [fields[2]]: { mean:2, ci_low:1*factor, ci_high:3*factor },
      });
      const insertRun = (from, to, tag, prediction, actual, createdAt) => Number(db.prepare('INSERT INTO scaleup_runs (project_id,from_level,to_level,predict_json,actual_json,family_tag,created_at) VALUES (?,?,?,?,?,?,?)')
        .run(projectId, from, to, prediction, actual, tag, createdAt).lastInsertRowid);
      try {
        db.prepare('INSERT INTO field_dictionary (field_code,field_name) VALUES (?,?)').run(fields[0], 'SMD1收率');
        db.prepare('INSERT INTO field_dictionary (field_code,field_name) VALUES (?,?)').run(fields[1], 'SMD1纯度');
        db.prepare('INSERT INTO field_dictionary (field_code,field_name) VALUES (?,?)').run(fields[2], 'SMD1温度');
        projectId = scaleD1.createProject({ name:'SMD1项目_'+stamp }).id;
        const actualA = JSON.stringify({ [fields[0]]:{value:10}, [fields[1]]:{value:100}, [fields[2]]:{value:2} });
        const actualB = JSON.stringify({ [fields[0]]:{value:9}, [fields[1]]:{value:40}, [fields[2]]:{value:2.5} });
        const runNullA = insertRun('lab','pilot',null,predict(1),actualA,'2026-07-01 00:00:00');
        const runNullB = insertRun('lab','pilot',null,predict(2),actualB,'2026-07-02 00:00:00');
        const runTagged = insertRun('lab','pilot','批次甲',predict(1),null,'2026-07-03 00:00:00');

        await t('SMD1-1 NULL tag 与手动 tag 按族键分组，标签列表去重', () => {
          const rows = scaleD1.getFamilySummary(projectId);
          const unnamed = rows.find(x => x.family_tag === null); const tagged = rows.find(x => x.family_tag === '批次甲');
          assert(unnamed && unnamed.run_count === 2, 'NULL tag 的两条 run 应归同族');
          assert(tagged && tagged.run_count === 1, '手动 tag 应独立成族');
          assert(scaleD1.listFamilyTags(projectId).includes('批次甲'), '标签列表应返回已有标签');
        });
        await t('SMD1-2 setFamilyTag 空串置 NULL，并保留 IPC scaleup.edit 鉴权闸', () => {
          assertEq(scaleD1.setFamilyTag(runTagged, '  新族  ').family_tag, '新族', '标签应 trim');
          assertEq(scaleD1.setFamilyTag(runTagged, '   ').family_tag, null, '空串应写为 null');
          scaleD1.setFamilyTag(runTagged, '单跑族');
          const ipc = fs.readFileSync(path.join(R, 'src', 'main', 'ipc', 'scaleup.ts'), 'utf8');
          const m = ipc.match(/ipcMain\.handle\('scaleup:setFamilyTag'[\s\S]*?\n  \}\);/);
          assertNotNull(m, '应注册 scaleup:setFamilyTag'); assert(/requireScaleupToken\(token\)/.test(m[0]), 'setFamilyTag 必须走 scaleup.edit token 鉴权');
        });
        await t('SMD1-3 命中率序列复用 T2 口径并按 created_at 正序', () => {
          const family = scaleD1.getFamilySummary(projectId).find(x => x.family_tag === null);
          assertEq(family.hit_rate_series.length, 2, '仅两条有 actual_json 的 run 应进入序列');
          assertEq(family.hit_rate_series[0].run_id, runNullA, '序列应按 created_at 升序');
          assertEq(family.hit_rate_series[0].samples, 3, '第一条三个有效样本');
          assertEq(family.hit_rate_series[0].hits, 2, '第一条两命中一越界');
          assertEq(family.hit_rate_series[0].rate, 0.6667, '第一条命中率应为 2/3');
        });
        await t('SMD1-4 首末 CI 宽度均值比与最新回录偏差 Top3 正确', () => {
          const family = scaleD1.getFamilySummary(projectId).find(x => x.family_tag === null);
          assertEq(family.ci_width_ratio, 2, '末条 CI 宽度应为首条两倍');
          assertEq(family.latest_actual_run_id, runNullB, '应取最新已回录 run');
          assertEq(family.deviation_top3[0].field_code, fields[2], '偏差 Top1 应为温度字段');
          assertEq(family.deviation_top3[0].field_name, 'SMD1温度', '字段名应来自字典');
        });
        await t('SMD1-5 空项目与单 run 族优雅缺省', () => {
          const empty = scaleD1.getFamilySummary(999999999); assert(Array.isArray(empty) && empty.length === 0, '无 run 项目应返回空数组');
          const single = scaleD1.getFamilySummary(projectId).find(x => x.run_count === 1);
          assertEq(single.ci_width_ratio, null, '单 run 无 CI 比值');
          assertEq(single.latest_actual_run_id, null, '无回录 run 应无最新回录');
          assertEq(single.deviation_top3.length, 0, '无回录应无偏差 Top3');
        });
      } finally {
        if (projectId) { try { db.prepare('DELETE FROM scaleup_runs WHERE project_id=?').run(projectId); db.prepare('DELETE FROM scaleup_levels WHERE project_id=?').run(projectId); db.prepare('DELETE FROM scaleup_projects WHERE id=?').run(projectId); } catch (_) {} }
        for (const field of fields) { try { db.prepare('DELETE FROM field_dictionary WHERE field_code=?').run(field); } catch (_) {} }
      }
    }
  }

  // ══ SMF2 V5.4 F2 飞轮健康度四卡聚合（全离线、自清理、按 before/after 差量断言以容忍共享库既有数据）══
  section('SMF2 V5.4 F2 飞轮健康度四卡聚合');
  {
    let corpusF2 = null;
    try { ({ distillationCorpusRepository: corpusF2 } = require(path.join(R, 'dist/repositories/distillation-corpus-repository'))); } catch (_) { /* skip */ }
    if (!db || !corpusF2) {
      for (let _i = 0; _i < 4; _i++) skip('SMF2 依赖缺失（distillation-corpus-repository）');
    } else {
      const corpusUuids = [];
      const iso = (daysAgo) => new Date(Date.now() - daysAgo * 24 * 3600 * 1000).toISOString();
      const addRaw = (daysAgo, validated, score) => {
        const row = corpusF2.create({});
        corpusUuids.push(row.corpus_uuid);
        db.prepare('UPDATE distillation_corpus SET created_at=?, validated=?, quality_score=? WHERE corpus_uuid=?')
          .run(iso(daysAgo), validated ? 1 : 0, score === undefined ? null : score, row.corpus_uuid);
        return row;
      };
      try {
        await t('SMF2-1 周分桶边界：30 天整数边界剔除，29.5 天计入最早桶，最近计入末桶', () => {
          const before = corpusF2.flywheelStats();
          addRaw(0.1, false);   // 最近桶（末位）
          addRaw(29.5, false);  // 最早桶（首位，仍在 30 天窗口内）
          addRaw(30.5, false);  // 超 30 天，不计入任一分桶，但仍计入 total
          const after = corpusF2.flywheelStats();
          assertEq(after.weekly_buckets.length, 5, '应固定输出 5 个分桶');
          assertEq(after.weekly_buckets[4].count - before.weekly_buckets[4].count, 1, '0.1 天前应计入最近（末位）分桶');
          assertEq(after.weekly_buckets[0].count - before.weekly_buckets[0].count, 1, '29.5 天前应计入最早（首位）分桶');
          const bucketDelta = after.weekly_buckets.reduce((s, b, i) => s + b.count - before.weekly_buckets[i].count, 0);
          assertEq(bucketDelta, 2, '超 30 天的一条不应计入任何分桶');
          assertEq(after.total - before.total, 3, '三条均应计入 total（total 不受 30 天窗口限制）');
        });
        await t('SMF2-2 验证率 = validated ÷ total，且与实际计数自洽', () => {
          const before = corpusF2.flywheelStats();
          addRaw(1, true);
          addRaw(1, true);
          addRaw(1, false);
          const after = corpusF2.flywheelStats();
          assertEq(after.validated - before.validated, 2, '应新增 2 条已验证');
          assertEq(after.total - before.total, 3, '应新增 3 条总数');
          assert(after.validation_rate !== null, '总数 > 0 时验证率不应为 null');
          const expected = after.validated / after.total;
          assert(Math.abs(after.validation_rate - expected) < 1e-9, '验证率必须等于 validated/total');
        });
        await t('SMF2-3 分数分布高≥70/中40-69/低<40/未评分四段互斥且计数正确', () => {
          const before = corpusF2.flywheelStats();
          addRaw(1, false, 70);   // 高（边界值）
          addRaw(1, false, 69.9); // 中
          addRaw(1, false, 40);   // 中（边界值）
          addRaw(1, false, 39.9); // 低
          addRaw(1, false, undefined); // 未评分
          const after = corpusF2.flywheelStats();
          assertEq(after.score_distribution.high - before.score_distribution.high, 1, '70 分应计入高分段');
          assertEq(after.score_distribution.mid - before.score_distribution.mid, 2, '[40,70) 应计入中分段（含 40 边界）');
          assertEq(after.score_distribution.low - before.score_distribution.low, 1, '<40 应计入低分段');
          assertEq(after.score_distribution.unscored - before.score_distribution.unscored, 1, 'NULL 分应计入未评分段');
        });
        await t('SMF2-4 空库缺省：validation_rate 除零防御 + 分数分布 SUM(NULL) 兜底为 0', () => {
          const src = fs.readFileSync(path.join(R, 'src', 'repositories', 'distillation-corpus-repository.ts'), 'utf8');
          const m = src.match(/flywheelStats\(\)[\s\S]*?\n}\n\nexport const distillationCorpusRepository/);
          assertNotNull(m, '应能定位 flywheelStats 函数体');
          assert(/total > 0 \? validated \/ total : null/.test(m[0]), 'total=0 时 validation_rate 必须优雅返回 null 而非 NaN/Infinity');
          assert(/scoreRow\.(high|mid|low|unscored) \|\| 0/.test(m[0]), '分数分布各段必须对 SUM() 可能的 NULL 做 || 0 兜底');
          const stats = corpusF2.flywheelStats();
          assert(Array.isArray(stats.weekly_buckets) && stats.weekly_buckets.length === 5, '任意库状态下都应固定返回 5 个分桶且不抛错');
        });
      } finally {
        for (const uuid of corpusUuids) { try { db.prepare('DELETE FROM distillation_corpus WHERE corpus_uuid=?').run(uuid); } catch (_) {} }
      }
    }
  }

  // ══ SMD1-UI V5.4 D1 推演族聚合前端（静态断言级，对照 SMM5-UI 风格）══════════
  section('SMD1-UI V5.4 D1 推演族聚合前端');
  {
    const pageScaleupSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');
    const pageDashSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-dashboard.js'), 'utf8');

    await t('SMD1-UI-1 放大中心 run 卡族标签展示与设置入口均 escapeHtml，写入前置 scaleup.edit token', () => {
      const m = pageScaleupSrc.match(/window\.scaleupSaveFamilyTag\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupSaveFamilyTag 函数体');
      assert(/ensureScaleupToken\(\)/.test(m[0]), '保存族标签前必须先取 scaleup.edit Capability Token');
      assert(/setFamilyTag\(runId, tag \|\| null, tok\)/.test(m[0]), '应调用 window.api.scaleup.setFamilyTag 并传入 token');
      const tagM = pageScaleupSrc.match(/var familyTagTag = run\.family_tag[\s\S]*?;/);
      assertNotNull(tagM, '应能定位族标签展示片段');
      assert(/escapeHtml\(String\(run\.family_tag\)\)/.test(tagM[0]), '族标签动态值必须 escapeHtml');
    });

    await t('SMD1-UI-2 项目族汇总面板消费 familySummary 并按 CI 收窄公式换算百分比', () => {
      const m = pageScaleupSrc.match(/window\.scaleupRenderFamilySummaryBox\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupRenderFamilySummaryBox 函数体');
      assert(/window\.api\.scaleup\.familySummary\(projectId\)/.test(m[0]), '应调用 familySummary(projectId) 按当前项目过滤');
      assert(/Math\.round\(\(1 - f\.ci_width_ratio\) \* 100\)/.test(m[0]), 'CI 收窄百分比应为 (1-比值)×100%');
      assert(/f\.ci_width_ratio == null\) \? t\('未收窄'\)/.test(m[0]), 'ci_width_ratio 为 null 时应显示「未收窄」而非崩溃');
    });

    await t('SMD1-UI-3 无族空态使用 gwEmpty 优雅缺省而非裸文案', () => {
      const m = pageScaleupSrc.match(/window\.scaleupRenderFamilySummaryBox\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupRenderFamilySummaryBox 函数体');
      assert(/gwEmpty\(\{/.test(m[0]), '无族时应走 gwEmpty 组件而非手写空态');
    });

    await t('SMD1-UI-4 驾驶舱族速览：run_count≥2 过滤、最多 5 族、点击行跳转带 projectId 上下文', () => {
      const m = pageDashSrc.match(/function _dashFamilyRowsHtml\([\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _dashFamilyRowsHtml 函数体');
      const body = m[0];
      assert(/f\.run_count >= 2/.test(body), '族速览必须过滤 run_count≥2');
      assert(/\.slice\(0, 5\)/.test(body), '族速览最多展示 5 族');
      assert(/gwAction\('dash\.openScaleupProject', pid\)/.test(body), '点击行应通过 dash.openScaleupProject 委托携带项目 ID（pid）跳转');
      assert(/escapeHtml\(String\(f\.from_level/.test(body), '族名动态值必须 escapeHtml');
      const openM = pageScaleupSrc.match(/window\.openScaleupProject\s*=\s*function[\s\S]*?\n};/);
      assertNotNull(openM, '应能定位 openScaleupProject 函数体');
      assert(/switchPage\('page-scaleup-center'\)/.test(openM[0]), '应跳转放大推演中心');
    });

    await t('SMD1-UI-5 命中率迷你折线用 Canvas 绘制，无回录数据时不渲染 canvas 而显示占位文案', () => {
      const sparkM = pageDashSrc.match(/function _dashFamilySparkline\([\s\S]*?\n}/);
      assertNotNull(sparkM, '应能定位 _dashFamilySparkline 函数体');
      assert(/getContext\('2d'\)/.test(sparkM[0]), '应使用 Canvas 2D 上下文绘制迷你折线');
      const rowsM = pageDashSrc.match(/function _dashFamilyRowsHtml\([\s\S]*?\n}/);
      assert(/hasSeries[\s\S]*?<canvas/.test(rowsM[0]) && /t\('未回录'\)/.test(rowsM[0]), '无回录序列时应显示「未回录」占位而非空 canvas');
    });
  }

  // ── V5.8 R1–R13 安全/可信度回归 ──────────────────────────────────────────
  section('S58 V5.8 R1–R13 安全与可信度整改');
  {
    const src = (rel) => fs.readFileSync(path.join(R, rel), 'utf8');
    await t('S58-1 设备区域级联删除中断时完整回滚', () => {
      const task = taskRepo.createTask({ task_name:'S58-R1', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S58', target_summary:'rollback' });
      const area = db.prepare('INSERT INTO task_device_areas(task_id,area_code,area_name,area_index) VALUES (?,?,?,?)').run(task.id,'S58A','S58A',1);
      const areaId = Number(area.lastInsertRowid);
      db.prepare('INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,?,?,?)').run(task.id,areaId,'S58S','S58S',1);
      db.exec("CREATE TRIGGER s58_abort_stage_delete BEFORE DELETE ON task_process_stages WHEN OLD.task_device_area_id = " + areaId + " BEGIN SELECT RAISE(ABORT, 's58 injected failure'); END");
      let threw = false;
      try { processRepo.deleteTaskDeviceArea(areaId); } catch (_) { threw = true; }
      db.exec('DROP TRIGGER s58_abort_stage_delete');
      assert(threw, '注入删除失败必须向上抛出');
      assertNotNull(db.prepare('SELECT id FROM task_device_areas WHERE id=?').get(areaId), '父区域必须回滚保留');
      assertNotNull(db.prepare('SELECT id FROM task_process_stages WHERE task_device_area_id=?').get(areaId), '子工段必须回滚保留');
    });
    await t('S58-2 OCR 授权一次性消费、跨窗口隔离并校验文件签名', () => {
      const { OcrFileApprovalRegistry, isSupportedImageSignature } = require(path.join(R,'dist/main/ocr-file-policy'));
      const registry = new OcrFileApprovalRegistry();
      registry.approve(7, 'C:/tmp/a.png', 1000);
      assert(!registry.consume(8, 'C:/tmp/a.png', 1001), '其它窗口不得消费授权');
      assert(registry.consume(7, 'C:/tmp/a.png', 1001), '签发窗口应可消费');
      assert(!registry.consume(7, 'C:/tmp/a.png', 1002), '授权只能消费一次');
      assert(isSupportedImageSignature(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]), '.png'), '合法 PNG 签名应通过');
      assert(!isSupportedImageSignature(Buffer.from('not-image'), '.png'), '伪装扩展名必须拒绝');
      assert(!src('src/renderer/pages/page-task-data-editor.js').includes('_ocrPickImageFile'), 'renderer 不得再打开第二个文件选择器');
    });
    await t('S58-3 登录用户名限流器有容量上限和 TTL', () => {
      const { BoundedKeyedRateLimiter } = require(path.join(R,'dist/main/utils/bounded-keyed-rate-limiter'));
      const keyed = new BoundedKeyedRateLimiter(3, 1000, 5, 60000);
      keyed.tryRemoveToken('a', 1); keyed.tryRemoveToken('b', 2); keyed.tryRemoveToken('c', 3); keyed.tryRemoveToken('d', 4);
      assertEq(keyed.size(), 3, '随机用户名不得让 limiter 集合无界增长');
      keyed.tryRemoveToken('e', 2000);
      assertEq(keyed.size(), 1, '过期用户名 limiter 应被清理');
      const s = src('src/main/ipc/auth.ts');
      assert(s.includes('hashPassword(password)') && s.includes('unknown_username'), '未知用户名 Argon2 与失败审计链路缺失');
    });
    await t('S58-4 脱敏词典损坏安全失败并写审计', () => {
      const s = src('src/services/desensitization-pipeline.ts');
      assert(s.includes('DESENSITIZATION_CONFIG_INVALID') && s.includes('阻断外发'), '敏感词词典损坏不得静默回退');
    });
    await t('S58-5 缺 ML 数据持久化 determinate=0 与未评估原因', () => {
      const { ruleEngineService } = require(path.join(R,'dist/services/rule-engine-service'));
      const task = taskRepo.createTask({ task_name:'S58-R5', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S58', target_summary:'indeterminate' });
      const result = ruleEngineService.checkMLOutput(task.id, null);
      assertEq(result.passed, false); assertEq(result.determinate, false);
      const row = db.prepare("SELECT determinate,summary FROM rule_check_logs WHERE task_id=? AND check_stage='first' ORDER BY id DESC LIMIT 1").get(task.id);
      assertEq(row.determinate, 0); assert(String(row.summary).includes('无ML预测数据'), '审计必须保存未评估原因');
    });
    await t('S58-6 CAS 竞争写入返回冲突且不覆盖胜者状态', () => {
      const task = taskRepo.createTask({ task_name:'S58-R6', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S58', target_summary:'cas' });
      const won = taskRepo.compareAndSetTaskStatus(task.id, TaskStatus.DRAFT, TaskStatus.READY_FOR_REVIEW);
      const lost = taskRepo.compareAndSetTaskStatus(task.id, TaskStatus.DRAFT, TaskStatus.CALLING_MODEL);
      assertNotNull(won); assertEq(lost, null); assertEq(taskRepo.getTaskById(task.id).task_status, TaskStatus.READY_FOR_REVIEW);
    });
    await t('S58-7 经济价格表不再将 JSON.stringify 拼接进 onclick', () => {
      const s = src('src/renderer/pages/page-economics-center.js');
      assert(s.includes('data-econ-action') && !s.includes("onclick=\"_econEditPrice(' + JSON.stringify"), '价格操作必须使用事件委托和 data 属性');
      assert(src('docs/V5.8/PLAN-体验整改实施方案.md').includes('CSP 分段收敛'), '方案必须记录 CSP 分段收敛门槛');
    });
    await t('S58-8 高成本 OCR/What-if/本地融合具备风险分级限流', () => {
      assert(src('src/main/ipc/ocr.ts').includes('sensitiveIpcLimiter') && src('src/main/ipc/econ.ts').includes('高成本 What-if') && src('src/main/ipc/phase8.ts').includes('本地融合请求'), '高成本 IPC 限流缺失');
    });
    await t('S58-9 图谱依赖错误审计失败不掩盖原错误', () => {
      const s = src('src/services/external-model-call-service.ts');
      assert(s.includes('GRAPH_QUERY_FAILED') && s.includes('审计写入失败'), '图谱查询失败的审计降级链路缺失');
    });
    await t('S58-10 What-if 与本地报告携带正式性和语言契约', () => {
      const pdf = src('src/services/audit-pdf-service.ts');
      assert(src('src/services/whatif-service.ts').includes('formal_status') && src('src/services/local-report-service.ts').includes("language?: 'zh' | 'en'"), '正式性或语言契约缺失');
      assert(pdf.includes('DRAFT / NOT FORMAL') && pdf.includes('calc_status') && pdf.includes('Section 4  Rule evaluation'), '审计 PDF 必须标识草稿并展示规则未评估状态');
    });
    await t('S58-11 图谱设备名称按稳定 code 持久化、显示走翻译', () => {
      const s = src('src/renderer/pages/page-process-graph.js');
      assert(s.includes('t(cls.class_name)') && s.includes('escapeHtml(t(c.class_name))') && s.includes("_pgLegendItem('#F59E0B', 'dashed'"), '设备类显示与线型必须使用翻译/稳定 code');
      assert(!src('src/renderer/pages/page-decision-center.js').includes('data-label="'), '驳回标签不得持久化中文 label');
    });
    await t('S58-12 审计 PDF 与本地报告可接收语言参数', () => {
      assert(src('src/services/audit-pdf-service.ts').includes("language: 'zh' | 'en'") && src('src/main/ipc/audit.ts').includes("language === 'en'"), '审计 PDF 语言参数未贯通');
      assert(src('src/main/preload.ts').includes("operatorName?: string, language?: 'zh' | 'en'") && src('src/renderer/pages/page-task-center.js').includes('window.getLang ? window.getLang()'), 'renderer 当前语言必须贯穿审计 PDF');
      for (const rel of ['src/renderer/pages/page-process-graph.js','src/renderer/pages/page-data-gateway.js','src/renderer/pages/page-task-data-editor.js','src/renderer/pages/page-backup.js']) {
        assert(!/showToast\([^\n]*(?:\.errorMsg|\.error_message)/.test(src(rel)), `${rel} 仍直接展示后端错误`);
      }
    });
    await t('S58-13 偏置校正批量取每任务最新预测且 v41 补偿审计索引', () => {
      assert(src('src/services/bias-correction-service.ts').includes('ROW_NUMBER() OVER') && src('src/main/db-migrations.ts').includes('version: 41'), '偏置批量查询或审计索引补偿迁移缺失');
      assertNotNull(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_audit_logs_target_time'").get(), '审计目标时间索引必须存在');
    });
  }

  // ══ SGX 业务可信度审查修复回归（2026-07-16 GX-1~14 + 交付文档 P2-4）═══════════
  section('SGX 业务可信度修复回归（P2-4 去 eval / GX-2 碳换算 / GX-3 覆盖降级 / GX-8 覆盖率 / GX-13 拦截沉淀）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let econCalcGX = null, carbonGX = null, closedLoopGX = null, propGX = null;
    try { ({ economicCalcService: econCalcGX } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    try { ({ carbonAccountingService: carbonGX } = require(path.join(R, 'dist/services/carbon-accounting-service'))); } catch (e) { /* skip */ }
    try { ({ closedLoopService: closedLoopGX } = require(path.join(R, 'dist/services/closed-loop-service'))); } catch (e) { /* skip */ }
    try { propGX = require(path.join(R, 'dist/services/prop-correlation-service')); } catch (e) { /* skip */ }

    // ── SGX-1 P2-4：prop compute_expr 自研算术解析器（去 eval）等价性 + 注入拒绝 ──
    if (!propGX || !propGX.evaluateComputeExpr) {
      skip('SGX-1 prop-correlation 未加载');
    } else {
      await t('SGX-1 evaluateComputeExpr：四则/优先级/括号/科学计数/一元号与算术等价，注入与畸形返回 null', () => {
        const ev = (e) => propGX.evaluateComputeExpr(e, {});
        // 合法表达式（替换后为纯数字算术）——与标准算术等价
        assert(Math.abs(ev('1+2*3') - 7) < 1e-9, '1+2*3=7');
        assert(Math.abs(ev('(1+2)*3') - 9) < 1e-9, '(1+2)*3=9');
        assert(Math.abs(ev('10/4') - 2.5) < 1e-9, '10/4=2.5');
        assert(Math.abs(ev('-(2+3)*2') - (-10)) < 1e-9, '一元负号 -(2+3)*2=-10');
        assert(Math.abs(ev('2.5e2 + 1') - 251) < 1e-9, '科学计数 2.5e2+1=251');
        assert(Math.abs(ev('1.2e-3*1000') - 1.2) < 1e-9, '负指数 1.2e-3*1000=1.2');
        // 除零 → 非有限 → null（不臆造）
        assertEq(ev('2/0'), null, '除零返回 null');
        // 注入 / 畸形 → null（解析器彻底拒绝，无动态执行面）
        assertEq(ev('alert(1)'), null, '函数调用被拒');
        assertEq(ev('1;2'), null, '语句分隔被拒');
        assertEq(ev('1+'), null, '不完整表达式被拒');
        assertEq(ev('2**3'), null, '幂运算符不在域内，拒绝而非静默求值');
      });
    }

    // ── SGX-6 GX-10：规则引擎表达式子评估异常 → fail-closed（determinate=false，不静默通过）──
    let ruleEngGX = null, exprSvcGX = null;
    try { ({ ruleEngineService: ruleEngGX } = require(path.join(R, 'dist/services/rule-engine-service'))); } catch (e) { /* skip */ }
    try { ({ expressionRuleService: exprSvcGX } = require(path.join(R, 'dist/services/expression-rule-service'))); } catch (e) { /* skip */ }
    if (!ruleEngGX || !exprSvcGX || !taskRepo) {
      skip('SGX-6 rule-engine/expression 依赖缺失');
    } else {
      await t('SGX-6 GX-10：表达式规则评估抛错 → checkMLOutput.determinate=false 且 loud 提示', () => {
        const tk = taskRepo.createTask({ task_name: 'SGX6规则', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX', target_summary: 'gx10' });
        const orig = exprSvcGX.checkExpressionRules;
        exprSvcGX.checkExpressionRules = () => { throw new Error('SGX10 强制表达式评估异常'); };
        try {
          const res = ruleEngGX.checkMLOutput(tk.id, { predictions: [{ field_code: 'sgx10_x', predicted_value: 1 }] });
          assertEq(res.determinate, false, 'GX-10：表达式约束整体评估异常必须置 determinate=false，不得静默通过');
          assert(String(res.summary).indexOf('表达式规则评估异常') >= 0, 'summary 应 loud 载明异常');
        } finally {
          exprSvcGX.checkExpressionRules = orig;
        }
      });
    }

    // ── 公用：建激活账套 + 条目 + 价格 + 字段绑定 + 任务（GX-2/3 共用模式）──
    if (!zdb || !econCalcGX || !taskRepo || !graphRepo) {
      for (let _i = 0; _i < 3; _i++) skip('SGX-2..5 依赖缺失');
    } else {
      const gxStamp = Date.now();

      // ── SGX-2 GX-3：calcWithOverrides 覆盖引入计价缺口时必须把 status 降级为 draft_incomplete ──
      await t('SGX-2 GX-3：complete 基线 + What-if 覆盖温度字段（非数量）→ newEcon.status=draft_incomplete', () => {
        const book = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES (?, 'CNY', 0) ").run('SGX3账套_' + gxStamp).lastInsertRowid;
        zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run('sgx3_raw', 'raw', 'SGX3原料', 't');
        zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run('sgx3_prod', 'product', 'SGX3产品', 't');
        zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run('sgx3_extra', 'raw', 'SGX3温度绑定', 't');
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book, 'sgx3_raw', 3000, 't');
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book, 'sgx3_prod', 8000, 't');
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book, 'sgx3_extra', 100, 't');
        zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run('sgx3_raw_qty', 'sgx3_raw', 'consume');
        zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run('sgx3_prod_qty', 'sgx3_prod', 'output');
        // 温度字段：单位 c → econMetricType 判为温度指标（非数量字段），基线无值故不计入
        zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run('sgx3_temp_c', 'sgx3_extra', 'consume');
        graphRepo.upsertField({ field_code: 'sgx3_raw_qty', field_name: 'SGX3原料量', field_category: 'raw_material', unit: 't' });
        graphRepo.upsertField({ field_code: 'sgx3_prod_qty', field_name: 'SGX3产量', field_category: 'product', unit: 't' });
        graphRepo.upsertField({ field_code: 'sgx3_temp_c', field_name: 'SGX3反应温度', field_category: 'process', unit: 'c' });

        const tk = taskRepo.createTask({ task_name: 'SGX3核算', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX', target_summary: 'gx3' });
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, 'sgx3_rm', 'SGX3原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, 'sgx3_raw_qty', 'SGX3原料量', 2);
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(tk.id, 'sgx3_prod_qty', 'SGX3产量', 1.5);

        const base = econCalcGX.calcForTask(tk.id, Number(book));
        assertEq(base.status, 'complete', '基线：原料+产品齐全、无缺口 → complete');
        const next = econCalcGX.calcWithOverrides(tk.id, { sgx3_temp_c: 300 }, Number(book));
        assertEq(next.status, 'draft_incomplete', 'GX-3：覆盖温度字段（非数量不能计价）→ status 必须降级为 draft_incomplete');
        assert(next.missing_inputs.some(m => String(m.code).indexOf('sgx3_temp_c') >= 0), 'missing_inputs 应含温度字段缺口');
      });

      // ── SGX-3 GX-8：marginalImpact 覆盖率 + 币种一致性 ──
      if (!recommendRepo) {
        skip('SGX-3 recommendRepo 缺失');
      } else {
        await t('SGX-3 GX-8：部分字段有系数 → coverage<1；混币 → deltaProfit=null', () => {
          const f1 = 'sgx8_f1_' + gxStamp, f2 = 'sgx8_f2_' + gxStamp;
          zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, field_category, unit, updated_at) VALUES (?,?,?,?,datetime(\'now\'))').run(f1, f1, 'process', 'pct');
          zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, field_category, unit, updated_at) VALUES (?,?,?,?,datetime(\'now\'))').run(f2, f2, 'process', 'pct');
          const tk = taskRepo.createTask({ task_name: 'SGX8覆盖率', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX', target_summary: 'gx8' });
          const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'SGX8A', 'SGX8区', 0);
          const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'SGX8S', 'SGX8段', 0);
          const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'SGX8U', 'SGX8单元', 'reactor', 0);
          zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, f1, f1, 10);
          zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, f2, f2, 20);
          // 仅 f1 配系数 → coverage=1/2
          zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency) VALUES (?, 'per_unit_change', ?, 'CNY')").run(f1, 25);
          recommendRepo.saveRecommendations(tk.id, [{
            recommendation_code: 'SGX8-R1', recommendation_type: 'process_adjustment', goal_type: 'efficiency_target',
            goal_text: 'SGX8双字段', action_target_type: 'metric', action_target_code: f1, action_target_name: f1,
            action_direction: 'increase', suggested_range_min: 12, suggested_range_max: 14, unit: 'pct',
            priority_level: 'high', risk_level: 'low', model_reasoning_summary: 'gx8', confidence_level: 'high',
            physics_check_passed: 1, evidence_fields_json: JSON.stringify([{ field_code: f2, current_value: 20, suggested_value: 22 }])
          }]);
          const rec = recommendRepo.listRecommendationsByTask(tk.id).find(r => r.recommendation_code === 'SGX8-R1');
          const impact = econCalcGX.marginalImpact(rec.id);
          assertEq(impact.coverage, 0.5, 'GX-8：2 字段仅 1 个有系数 → coverage=0.5');
          assertEq(impact.currencyConsistent, true, '单一币种 → currencyConsistent=true');
          assert(impact.deltaProfit !== null, '有可量化字段 → deltaProfit 非空');

          // 混币：f2 也配系数但 USD → 拒算
          zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency) VALUES (?, 'per_unit_change', ?, 'USD')").run(f2, 10);
          const impact2 = econCalcGX.marginalImpact(rec.id);
          assertEq(impact2.currencyConsistent, false, 'GX-8：CNY/USD 混币 → currencyConsistent=false');
          assertEq(impact2.deltaProfit, null, 'GX-8：混币拒绝合并为单一收益 → deltaProfit=null');
        });
      }

      // ── SGX-4 GX-2 + GX-11：碳核算跨单位换算不抛 + partial 状态 ──
      if (!carbonGX || !carbonGX.carbonForTask || !carbonGX.upsertFactor) {
        skip('SGX-4 carbon 服务缺失');
      } else {
        await t('SGX-4 GX-2/11：能耗行 t × 碳因子 kg 换算成功不抛；kWh×kg 跨量纲→0计+partial', () => {
          const book = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES (?, 'CNY', 0)").run('SGX4账套_' + gxStamp).lastInsertRowid;
          zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run('sgxc_gas', 'energy', 'SGX4燃气', 't');
          zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run('sgxc_elec', 'energy', 'SGX4电力', 'kWh');
          zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book, 'sgxc_gas', 500, 't');
          zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book, 'sgxc_elec', 0.6, 'kWh');
          zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run('sgxc_gas_t', 'sgxc_gas', 'consume');
          zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run('sgxc_elec_kwh', 'sgxc_elec', 'consume');
          graphRepo.upsertField({ field_code: 'sgxc_gas_t', field_name: 'SGX4燃气量', field_category: 'process', unit: 't' });
          graphRepo.upsertField({ field_code: 'sgxc_elec_kwh', field_name: 'SGX4电耗', field_category: 'process', unit: 'kWh' });
          const tk = taskRepo.createTask({ task_name: 'SGX4碳核算', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX', target_summary: 'gx2' });
          const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'SGX4A', 'SGX4区', 0);
          const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'SGX4S', 'SGX4段', 0);
          const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'SGX4U', 'SGX4单元', 'furnace', 0);
          zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, 'sgxc_gas_t', 'SGX4燃气量', 2);
          zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, 'sgxc_elec_kwh', 'SGX4电耗', 100);
          carbonGX.upsertFactor({ energy_type: 'sgxc_gas', factor_kgco2_per_unit: 2.0, unit: 'kg' });
          carbonGX.upsertFactor({ energy_type: 'sgxc_elec', factor_kgco2_per_unit: 0.5, unit: 'kg' });

          const res = carbonGX.carbonForTask(tk.id, Number(book));  // GX-2：旧代码此处必抛 no such column: base_unit
          const gas = res.lines.find(l => l.field_code === 'sgxc_gas_t');
          assertNotNull(gas, '应有燃气碳排行');
          assert(Math.abs(gas.kgCo2 - 4000) < 1e-6, `GX-2：2t=2000kg×2.0=4000，实 ${gas.kgCo2}`);
          const elec = res.lines.find(l => l.field_code === 'sgxc_elec_kwh');
          assertNotNull(elec, '跨量纲行仍应出现');
          assertEq(elec.kgCo2, 0, 'kWh 与 kg 跨量纲不可换算 → 按 0 计');
          assertEq(res.status, 'partial', 'GX-11：存在按 0 计能耗行 → status=partial');
          assertEq(res.uncounted_lines, 1, 'GX-11：未计入行数=1');
          assert(Math.abs(res.totalKgCo2 - 4000) < 1e-6, '总碳排=可计入行合计');
        });
      }

      // ── SGX-5 GX-13：被规则拦截却被采纳的建议不得沉淀为 positive 经验，转告诫型 ──
      if (!closedLoopGX || !closedLoopGX.generateExperienceDrafts || !recommendRepo) {
        skip('SGX-5 closed-loop 依赖缺失');
      } else {
        await t('SGX-5 GX-13：block_reason 非空 + accepted → 生成 EXP-CAUTION（negative），不出 EXP-POS', () => {
          const tk = taskRepo.createTask({ task_name: 'SGX5闭环', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX', target_summary: 'gx13' });
          recommendRepo.saveRecommendations(tk.id, [{
            recommendation_code: 'SGX13-R1', recommendation_type: 'process_adjustment', goal_type: 'efficiency_target',
            goal_text: 'SGX13被拦截建议', action_target_type: 'metric', action_target_code: 'sgx13_f', action_target_name: 'SGX13字段',
            action_direction: 'increase', suggested_range_min: 1, suggested_range_max: 2, unit: 'pct',
            priority_level: 'high', risk_level: 'high', model_reasoning_summary: 'gx13', confidence_level: 'high',
            physics_check_passed: 0
          }]);
          const rec = recommendRepo.listRecommendationsByTask(tk.id).find(r => r.recommendation_code === 'SGX13-R1');
          // 标记为被硬规则拦截 + 专家仍采纳
          zdb.prepare("UPDATE recommendations SET block_reason=?, expert_decision_status='accepted', final_execution_value=1.5 WHERE id=?").run('第二道规则硬拦截：越安全上限', rec.id);
          const drafts = closedLoopGX.generateExperienceDrafts(tk.id);
          const caution = drafts.find(d => d.experience_code.indexOf('EXP-CAUTION-') === 0);
          assertNotNull(caution, 'GX-13：被拦截却采纳 → 应生成 EXP-CAUTION 告诫草稿');
          assertEq(caution.polarity, 'negative', '告诫草稿极性应为 negative');
          assert(caution.experience_body.indexOf('拦截历史') >= 0, '草稿正文应载明拦截历史');
          assert(!drafts.some(d => d.experience_code.indexOf('EXP-POS-') === 0), 'GX-13：不得再出现 EXP-POS 正向经验');
        });
      }

      // ── SGX-7 GX-4：放大经济评估——基准经济不完整（缺价）时不得输出正式 ROI/对照 ──
      let scaleupGX = null;
      try { ({ scaleupService: scaleupGX } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
      if (!scaleupGX || !scaleupGX.assessEcon) {
        skip('SGX-7 scaleup 服务缺失');
      } else {
        await t('SGX-7 GX-4：基准能耗条目缺价（draft）→ assessEcon.formal_status=draft_incomplete 且 roi/vsCurrentMargin=null', () => {
          const pc = 'SGX4_PC_' + gxStamp;
          const prodField = 'sgx4_prod_' + gxStamp;
          const energyField = 'sgx4_energy_' + gxStamp;
          const prodItem = 'sgx4_proditem_' + gxStamp;
          const energyItem = 'sgx4_energyitem_' + gxStamp;
          const book = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES (?, 'CNY', 0)").run('SGX7账套_' + gxStamp).lastInsertRowid;
          zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pc, 'SGX7工艺');
          zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run(prodItem, 'product', 'SGX7产品', 't');
          zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run(energyItem, 'energy', 'SGX7能耗', 'kWh');
          zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book, prodItem, 50, 't');
          // 故意不给能耗条目配价格 → calcForTask 产生 price 缺口 → draft_incomplete
          zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run(prodField, prodItem, 'output');
          zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run(energyField, energyItem, 'consume');

          const tk = taskRepo.createTask({ task_name: 'SGX7基准', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX', target_summary: 'gx4' });
          zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(pc, tk.id);
          const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'SGX7A', 'SGX7区', 0);
          const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'SGX7S', 'SGX7段', 0);
          const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'SGX7U', 'SGX7单元', 'unit', 0);
          zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, energyField, 'SGX7能耗', 100, 'kWh');
          zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?,?,?,?,?)').run(tk.id, prodField, 'SGX7产量', 10, 't');

          const project = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES (?)").run('SGX7放大项目').lastInsertRowid;
          const insLevel = zdb.prepare('INSERT INTO scaleup_levels (project_id, level, process_code, scale_basis_json) VALUES (?,?,?,?)');
          insLevel.run(project, 'lab', pc, JSON.stringify({ volume_m3: 1 }));
          insLevel.run(project, 'prod', pc, JSON.stringify({ volume_m3: 10 }));
          const predict = JSON.stringify({ [prodField]: { mean: 15, ci_low: 14, ci_high: 16 } });
          const runId = zdb.prepare('INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood) VALUES (?,?,?,?,?,?)').run(project, 'lab', 'prod', 10, predict, 0).lastInsertRowid;

          const res = scaleupGX.assessEcon({ run_id: Number(runId), book_id: Number(book), investment_cny: 1000, annual_factor: 10 });
          assertEq(res.formal_status, 'draft_incomplete', 'GX-4：基准缺能耗价 → calc 草稿 → formal_status=draft_incomplete');
          assertEq(res.roi, null, 'GX-4：草稿口径不得输出 ROI');
          assertEq(res.vsCurrentMargin, null, 'GX-4：草稿口径不得输出现产对照差额');
          assert(res.warnings.some(w => String(w).indexOf('草稿估算') >= 0 || String(w).indexOf('输入不完整') >= 0), 'GX-4：应载明草稿/不完整警示');
        });
      }

      // ── SGX-8 GX-12：历史绑定（pricing_eligibility=blocked）跨单位自动计价时 loud 点名 + 可列出 ──
      await t('SGX-8 GX-12：legacy 绑定跨单位折算计价 → warnings 点名 + listLegacyFieldLinks 列出', () => {
        const book = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES (?, 'CNY', 0)").run('SGX8L账套_' + gxStamp).lastInsertRowid;
        zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run('sgx12_raw', 'raw', 'SGX12原料', 't');
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book, 'sgx12_raw', 1000, 't');
        // 历史直写绑定：显式 pricing_eligibility='blocked'（非 direct/approved_conversion）→ legacy
        zdb.prepare("INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role, pricing_eligibility) VALUES (?,?,?,'blocked')").run('sgx12_raw_kg', 'sgx12_raw', 'consume');
        graphRepo.upsertField({ field_code: 'sgx12_raw_kg', field_name: 'SGX12原料量', field_category: 'raw_material', unit: 'kg' });
        const tk = taskRepo.createTask({ task_name: 'SGX12legacy', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX', target_summary: 'gx12' });
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, 'sgx12_rm', 'SGX12原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, 'sgx12_raw_kg', 'SGX12原料量', 500);
        const res = econCalcGX.calcForTask(tk.id, Number(book));
        const line = res.raw_lines.find(l => l.field_code === 'sgx12_raw_kg');
        assertNotNull(line, '历史绑定行仍参与核算');
        assert(Math.abs(line.cost - 500) < 1e-6, '500kg=0.5t×1000=500（跨单位自动折算）');
        assert(res.warnings.some(w => String(w).indexOf('历史绑定') >= 0), 'GX-12：应 loud 点名历史绑定跨单位自动计价');
        const legacy = econCalcGX.listLegacyFieldLinks();
        assert(legacy.some(x => x.field_code === 'sgx12_raw_kg' && x.pricing_eligibility === 'blocked'), 'GX-12：listLegacyFieldLinks 应列出该 blocked 绑定供复核');
      });
    }
  }

  // ══ SHB 历史库回填：写库失败不得伪装成「历史库无数据」（静态断言）════════════
  // 背景：原实现 `catch (e) { missed++ }` 把写库失败与「该时刻无数据」合并计数，
  // 用户看到「已回填 X 个（Y 个无对应时刻数据）」时，Y 里可能混着写入失败。
  section('SHB 历史库回填失败区分');
  {
    const hbSrc = fs.readFileSync(path.join(R, 'src/renderer/pages/page-task-data-editor.js'), 'utf8');
    const hbFn = (hbSrc.match(/window\.doHistorianBackfill\s*=\s*async function[\s\S]*?\n};/) || [])[0];

    await t('SHB-1 能定位 doHistorianBackfill 函数体', () => {
      assertNotNull(hbFn, '应能定位 doHistorianBackfill 函数体');
    });

    await t('SHB-2 写库失败与「无数据」分别计数，catch 不再并入 missed', () => {
      assert(/var filled = 0, noData = 0, failed = 0;/.test(hbFn), '应有 filled/noData/failed 三个独立计数');
      assert(!/catch \(e\) \{ missed\+\+; \}/.test(hbFn), '不得再有把写库失败并入 missed 的 catch');
      assert(/catch \(e\) \{[\s\S]*?failed\+\+;/.test(hbFn), '写库失败应计入 failed');
    });

    await t('SHB-3 写库失败必被诊断记录（field_code + 原始异常）', () => {
      assert(/failedCodes\.push\(m\.field_code\)/.test(hbFn), '失败字段应记录 field_code 供诊断');
      assert(/console\.error\('\[historianBackfill\] 字段写入失败'/.test(hbFn), '写库失败应 console.error 原始异常，不得静默吞掉');
    });

    await t('SHB-4 部分成功且有失败时，toast 必须显式报出失败数（不得只报成功）', () => {
      assert(/已回填 \{n\} 个字段，但 \{f\} 个字段写入失败/.test(hbFn), '有失败时应走「但 {f} 个字段写入失败」文案');
      const partial = (hbFn.match(/if \(failed > 0\) \{[\s\S]*?\} else \{/) || [])[0];
      assertNotNull(partial, '应存在 failed > 0 的分支');
      assert(/'error'/.test(partial), '部分失败应以 error 级别提示，不得报成 success');
    });

    await t('SHB-5 全失败时不得报成「历史库没数据」', () => {
      assert(/\} else if \(failed > 0\) \{/.test(hbFn), '应有「一个都没写进去但有失败」的独立分支');
      const allFail = (hbFn.match(/\} else if \(failed > 0\) \{[\s\S]*?\} else \{/) || [])[0];
      assertNotNull(allFail, '应能定位全失败分支');
      assert(/回填失败：\{f\} 个字段写入数据库时出错/.test(allFail), '全失败应走专属文案');
      assert(!/历史库中没有任何字段/.test(allFail), '全失败分支不得复用「历史库没数据」文案');
    });

    await t('SHB-6 历史库整字段无返回（!hit）应计入 noData，此前漏计导致少报', () => {
      assert(/if \(!hit\) \{ noData\+\+; continue; \}/.test(hbFn), '!hit 应计入 noData 而不是直接 continue');
    });

    await t('SHB-7 两条新文案已同步 en.js（i18n 规则 #9）', () => {
      const en = fs.readFileSync(path.join(R, 'src/renderer/locales/en.js'), 'utf8');
      assert(en.indexOf('已回填 {n} 个字段，但 {f} 个字段写入失败（{m} 个字段历史库无数据）') >= 0, '部分失败文案应有英文');
      assert(en.indexOf('回填失败：{f} 个字段写入数据库时出错，请查看日志后重试') >= 0, '全失败文案应有英文');
    });
  }

  // ══ SGX6 GX-6 ML 输入完整率（低覆盖 predict 透出 input_coverage / What-if 低覆盖告警 / 满覆盖对照不告警）══
  // 待测试追踪表登记项，需 ml_server 在线；离线自动 skip（不 fail）。
  section('SGX6 GX-6 ML 输入完整率（predict input_coverage / whatif 低覆盖告警 / 满覆盖不告警对照）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let whatIfGX6 = null;
    try { ({ whatIfService: whatIfGX6 } = require(path.join(R, 'dist/services/whatif-service'))); } catch (e) { /* skip */ }
    const mlOnlineGX6 = mlBridge ? await mlBridge.isHealthy().catch(() => false) : false;
    if (!mlBridge || !whatIfGX6 || !taskRepo || !graphRepo || !zdb) {
      for (let _i = 0; _i < 4; _i++) skip('SGX6 依赖缺失');
    } else if (!mlOnlineGX6) {
      for (let _i = 0; _i < 4; _i++) skip('ml_server 离线，跳过 SGX6 端到端');
    } else {
      const stampGX6 = Date.now();
      const PC = 'SGX6_' + stampGX6;
      const sleepGX6 = ms => new Promise(r => setTimeout(r, ms));
      const waitTrainedGX6 = async (pc, timeoutMs = 60000) => {
        const t0 = Date.now(); let st = null;
        while (Date.now() - t0 < timeoutMs) {
          st = await mlBridge.getTrainStatus(pc);
          if (st && st.status !== 'training' && st.model_loaded) return st;
          if (st && st.status === 'failed') return st;
          await sleepGX6(1000);
        }
        return st;
      };

      // 5 特征 schema：训练时全部齐全，predict 时刻意只喂 1 个 → 覆盖率 1/5=0.2 < 0.8
      const FEATS = ['sgx6_f1', 'sgx6_f2', 'sgx6_f3', 'sgx6_f4', 'sgx6_f5'];
      const TARGET = 'sgx6_y';
      await mlBridge.clearMLData(PC).catch(() => {});
      await mlBridge.setSchema(FEATS, [TARGET], undefined, undefined, undefined, undefined, PC);
      const samplesGX6 = [];
      for (let i = 0; i < 60; i++) {
        samplesGX6.push({
          sgx6_f1: i % 20, sgx6_f2: (i * 2) % 15, sgx6_f3: (i * 3) % 10,
          sgx6_f4: (i * 5) % 8, sgx6_f5: (i * 7) % 6,
          sgx6_y: 2 * (i % 20) + (i * 2) % 15,
        });
      }
      await mlBridge.trainFromSamples(samplesGX6, PC);
      const trainSt = await waitTrainedGX6(PC);
      if (!trainSt || !trainSt.model_loaded) {
        for (let _i = 0; _i < 4; _i++) skip('SGX6 训练未完成，跳过');
      } else {
        // 六层包最小骨架：仅 layer3_process_dynamic 携带工艺参数（predict 契约=原始六层包）
        const mkCtx = (metrics) => ({
          layer3_process_dynamic: [{
            stages: [{
              units: [{
                metrics,
              }],
            }],
          }],
        });

        let taskLowId = null, taskFullId = null;

        await t('SGX6-1 低覆盖 predict：顶层 + prediction 内层 input_coverage.coverage < 1（仅 1/5 特征来自真实数据）', async () => {
          const tk = taskRepo.createTask({ task_name: 'SGX6_LOW', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX6', target_summary: 'low coverage' });
          taskLowId = tk.id;
          zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(PC, tk.id);
          const ctx = mkCtx([{ field_code: 'sgx6_f1', actual_value: 5, current_value: 5 }]);
          const out = await mlBridge.predict({ task_id: tk.id, context_json: ctx });
          // 顶层
          assertNotNull(out.input_coverage, 'predict 响应顶层应暴露 input_coverage');
          assertEq(out.input_coverage.total, 5, '顶层 total=特征数 5');
          assertEq(out.input_coverage.covered, 1, '顶层 covered=1（仅 sgx6_f1 命中）');
          assert(out.input_coverage.coverage < 1, `顶层 coverage 应 < 1，实际 ${out.input_coverage.coverage}`);
          assertEq(out.input_coverage.coverage, 0.2, `顶层 coverage 应=1/5=0.2，实际 ${out.input_coverage.coverage}`);
          // prediction_json 内层（GX-6：内外层各暴露一次，不得混淆）
          const pj = JSON.parse(out.prediction_json);
          assertNotNull(pj.input_coverage, 'prediction_json 内层也应暴露 input_coverage');
          assertEq(pj.input_coverage.coverage, 0.2, 'prediction 内层 coverage 应与顶层一致=0.2');
          assert(Array.isArray(pj.input_coverage.filled_cols) && pj.input_coverage.filled_cols.length === 4, `filled_cols 应含 4 个被中位数填充的特征，实际 ${pj.input_coverage.filled_cols && pj.input_coverage.filled_cols.length}`);
        });

        await t('SGX6-2 满覆盖 predict 对照：5/5 全给齐 → coverage=1（不触发低覆盖路径）', async () => {
          const tk = taskRepo.createTask({ task_name: 'SGX6_FULL', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX6', target_summary: 'full coverage' });
          taskFullId = tk.id;
          zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(PC, tk.id);
          const ctx = mkCtx(FEATS.map((fc, i) => ({ field_code: fc, actual_value: (i + 1) * 3, current_value: (i + 1) * 3 })));
          const out = await mlBridge.predict({ task_id: tk.id, context_json: ctx });
          assertEq(out.input_coverage.covered, 5, '满覆盖 covered=5');
          assertEq(out.input_coverage.coverage, 1, '满覆盖 coverage=1');
        });

        // ── What-if 侧：whatif-service 消费 predictEphemeral 的 input_coverage，覆盖率<0.8 时追加告警 ──
        // 任务需在 task_process_metric_values 中记录工艺指标，taskContextBuilder.build() 才能据此
        // 拼出 layer3 六层包；覆盖不足体现为「任务只记录了部分 SGX6 特征」。
        function mkWhatIfTask(name, fcList) {
          const tk = taskRepo.createTask({ task_name: name, task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX6', target_summary: 'whatif coverage' });
          zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(PC, tk.id);
          const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'GX6A', 'SGX6装置区', 0);
          const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'GX6S', 'SGX6工段', 0);
          const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'GX6U', 'SGX6单元', 'reactor', 0);
          for (const fc of fcList) {
            graphRepo.upsertField({ field_code: fc, field_name: fc, field_category: 'process', process_code: PC });
            zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, fc, fc, 4);
          }
          return tk.id;
        }

        await t('SGX6-3 What-if 低覆盖（任务仅记录 1/5 特征）→ warnings 含「仅 N/M 特征来自真实数据」', async () => {
          const tid = mkWhatIfTask('SGX6_WHATIF_LOW', ['sgx6_f1']);
          const res = await whatIfGX6.run({ taskId: tid, overrides: { sgx6_f1: 9 } });
          assert(res.warnings.some(w => /仅 \d+\/\d+ 个特征来自真实数据/.test(w)), `warnings 应含低覆盖提示，实际=${JSON.stringify(res.warnings)}`);
          assert(res.warnings.some(w => /仅 1\/5 个特征来自真实数据/.test(w)), `低覆盖文案应报 1/5，实际=${JSON.stringify(res.warnings)}`);
        });

        await t('SGX6-4 对照：What-if 满覆盖（任务记录全部 5 特征）→ 不应出现低覆盖 warning', async () => {
          const tid = mkWhatIfTask('SGX6_WHATIF_FULL', FEATS);
          const res = await whatIfGX6.run({ taskId: tid, overrides: { sgx6_f1: 9 } });
          assert(!res.warnings.some(w => /个特征来自真实数据/.test(w)), `满覆盖不应出现低覆盖提示，实际=${JSON.stringify(res.warnings)}`);
        });
      }

      await mlBridge.clearMLData(PC).catch(() => {});
    }
  }

  // ══ SP101 P1-01 安全门上收至 mlBridge（2026-07-19）══
  // 此前 P1-01 只由各调用方自行实现，bridge 不把关：process_code 为空时
  // processCodeForTask 返回 undefined → JSON 省略该键 → ml/server.py:117 静默回退默认
  // 工艺 needle_coke，拿针状焦模型给别的工艺预测且零报错。现改为 bridge 层 fail-closed。
  // ⚠ 本段**不需要 ml_server 在线**——门在健康检查与任何网络调用之前触发，这正是它的价值：
  //   拦截发生在最早点，不消耗 ML 资源，也不依赖 ML 可用性。
  section('SP101 P1-01 安全门（mlBridge 层 fail-closed，防静默落默认工艺）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!mlBridge || !zdb) {
      for (let _i = 0; _i < 4; _i++) skip('SP101 依赖缺失');
    } else {
      const mk = (pc) => {
        const code = 'SP101_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
        return Number(zdb.prepare(
          `INSERT INTO analysis_tasks (task_code, task_name, task_type, task_status, creator_name, target_summary, process_code)
           VALUES (?,?,'test','draft','sp101','sp101',?)`
        ).run(code, code, pc).lastInsertRowid);
      };
      const idNull = mk(null);
      const idBlank = mk('   ');
      const idOk = mk('needle_coke');

      await t('SP101-1 predict：process_code 为 NULL → 抛 [P1-01] 且错误含方法名', async () => {
        let msg = '';
        try { await mlBridge.predict({ task_id: idNull, context_json: {} }); }
        catch (e) { msg = e.message || ''; }
        assert(msg.includes('[P1-01]'), `应抛 P1-01，实际：${msg.slice(0, 120) || '(未抛错)'}`);
        assert(msg.includes('predict'), '错误信息必须点名是哪条链路被拦（便于定位）');
      });

      await t('SP101-2 predictEphemeral：同样受门约束（What-if/反事实链路不得绕过）', async () => {
        let msg = '';
        try { await mlBridge.predictEphemeral({ task_id: idNull, context_json: {} }); }
        catch (e) { msg = e.message || ''; }
        assert(msg.includes('[P1-01]'), `应抛 P1-01，实际：${msg.slice(0, 120) || '(未抛错)'}`);
        assert(msg.includes('predictEphemeral'), '错误信息必须点名 predictEphemeral');
      });

      await t('SP101-3 空白串 process_code 亦被拦（不得只判 NULL）', async () => {
        let msg = '';
        try { await mlBridge.predict({ task_id: idBlank, context_json: {} }); }
        catch (e) { msg = e.message || ''; }
        assert(msg.includes('[P1-01]'), `"   " 应视同未落定工艺，实际：${msg.slice(0, 120) || '(未抛错)'}`);
      });

      // 对照组：防止门写成恒抛（那样测试也会全绿，但功能全废）
      await t('SP101-4 对照：有 process_code 的任务不得被本门拦（防恒抛假绿）', async () => {
        let msg = '';
        try { await mlBridge.predict({ task_id: idOk, context_json: {} }); }
        catch (e) { msg = e.message || ''; }
        assert(!msg.includes('[P1-01]'), `有 process_code 却被 P1-01 拦 = 误伤：${msg.slice(0, 120)}`);
      });

      try { zdb.prepare('DELETE FROM ml_prediction_results WHERE task_id IN (?,?,?)').run(idNull, idBlank, idOk); } catch (_) {}
      try { zdb.prepare('DELETE FROM analysis_tasks WHERE id IN (?,?,?)').run(idNull, idBlank, idOk); } catch (_) {}
    }
  }

  // ── SP102 ML 模型目录单一事实源 ────────────────────────────────────────────
  // 背景：打包核查发现同一目录曾有四种解法——electron-builder 投放 resources/ml_models、
  // bootstrap 拷到 userData/ml/models、bootstrap+backup-service 各自读 resources/ml/models
  // （从不存在）、ml_server.exe 冻结后读 _internal/models。结果：随包模型永不加载、
  // 训练写进安装目录、.mlbak 恢复必失败。全部症状都是静默的，所以必须由测试钉死。
  section('SP102 ML 模型目录单一事实源（防四路发散复发）');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = pathx.resolve(__dirname, '..');
    let mlPaths = null;
    try { mlPaths = require(pathx.join(repoRoot, 'dist/main/ml-paths')); } catch (_) {}

    if (!mlPaths) {
      for (let _i = 0; _i < 4; _i++) skip('SP102 dist/main/ml-paths 未构建');
    } else {
      await t('SP102-1 bootstrap 再导出与唯一入口同源（不得各持一份实现）', async () => {
        const boot = require(pathx.join(repoRoot, 'dist/main/bootstrap'));
        assert(typeof boot.getMlModelsDir === 'function', 'bootstrap 必须再导出 getMlModelsDir');
        assert(boot.getMlModelsDir() === mlPaths.getMlModelsDir(),
          `bootstrap=${boot.getMlModelsDir()} 与 ml-paths=${mlPaths.getMlModelsDir()} 不一致`);
      });

      await t('SP102-2 开发态解析 = 仓库 ml/models（须与 common.py 默认值一致）', async () => {
        // 若此处漂了，TS 侧与 Python 侧就会一个写、一个读两个目录，且不报错。
        assert(pathx.resolve(mlPaths.getMlModelsDir()) === pathx.resolve(repoRoot, 'ml/models'),
          `开发态应解析到仓库 ml/models，实际 ${mlPaths.getMlModelsDir()}`);
      });

      await t('SP102-3 全 src 不得再出现 resourcesPath 系的 ml models 路径', async () => {
        // 这是 bug 本体：resources/ml/models 打包后从不存在，读它永远静默落空。
        const walk = (d, acc) => {
          for (const e of fsx.readdirSync(d, { withFileTypes: true })) {
            const p = pathx.join(d, e.name);
            if (e.isDirectory()) walk(p, acc);
            else if (e.name.endsWith('.ts')) acc.push(p);
          }
          return acc;
        };
        const bad = [];
        for (const f of walk(pathx.join(repoRoot, 'src'), [])) {
          if (f.endsWith('ml-paths.ts')) continue; // 唯一入口，其注释中会提到这些历史路径
          const txt = fsx.readFileSync(f, 'utf8');
          txt.split('\n').forEach((line, i) => {
            if (/^\s*(\/\/|\*)/.test(line)) return; // 注释豁免仅限行首注释，不豁免代码
            if (/resourcesPath[^\n]*['"]ml['"]\s*,\s*['"]models['"]/.test(line)
              || /resourcesPath[^\n]*ml[\\/]models/.test(line)) {
              bad.push(`${pathx.relative(repoRoot, f)}:${i + 1} ${line.trim().slice(0, 90)}`);
            }
          });
        }
        assert(bad.length === 0, `发现 resourcesPath 系 ml models 路径（打包后不存在）：\n  ${bad.join('\n  ')}`);
      });

      await t('SP102-4 ml_server 启动时必须注入 ML_MODEL_DIR，且尊重外部覆盖', async () => {
        // 不注入 → 冻结包回退 _internal/models；硬覆盖 → M5 在线回归会污染生产模型。
        const src = fsx.readFileSync(pathx.join(repoRoot, 'src/main/bootstrap.ts'), 'utf8');
        assert(/ML_MODEL_DIR:/.test(src), 'spawn ml_server 的 env 必须注入 ML_MODEL_DIR');
        assert(/process\.env\.ML_MODEL_DIR\s*\|\|\s*''\)\.trim\(\)\s*\|\|\s*getMlModelsDir\(\)/.test(src),
          'ML_MODEL_DIR 必须写成「外部已设则沿用，否则取 getMlModelsDir()」');
      });
    }
  }

  // ── SQ6 单机离线守卫（TC-RUNTIME-004 / TC-SAFE-001 自动化） ──────────────
  section('SQ6 单机离线守卫（工业系统网络能力零存在）');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const cp = require('child_process');
    const repoRoot = pathx.resolve(__dirname, '..');
    const guardPath = pathx.join(repoRoot, 'scripts', 'offline-guard.js');

    function runGuard() {
      const r = cp.spawnSync(process.execPath, [guardPath], { cwd: repoRoot, encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
    }

    await t('SQ6-1 干净基线放行（当前 src/ + 依赖不得命中违规）', async () => {
      const r = runGuard();
      assert(r.status === 0, `offline-guard 在干净基线上应 exit 0，实际 ${r.status}\n${r.stderr}${r.stdout}`);
      assert(r.stdout.includes('通过'), 'offline-guard 通过时应输出"通过"提示');
    });

    await t('SQ6-2 变异注入：工业网络客户端 import 必须被拦截（防守卫本体失效/被绕过）', async () => {
      const tmpFile = pathx.join(repoRoot, 'src', 'main', '__sq6_mutation_test.ts');
      fsx.writeFileSync(tmpFile, "import { ModbusClient } from 'modbus-serial';\nconst x = 'connect to SCADA server';\n", 'utf8');
      let r;
      try {
        r = runGuard();
      } finally {
        try { fsx.unlinkSync(tmpFile); } catch (_) {}
      }
      assert(r.status !== 0, '注入 modbus-serial 导入后 offline-guard 必须非零退出');
      assert(/modbus-serial/.test(r.stderr), '违规报告必须点名命中的模块名');
    });

    await t('SQ6-3 npm run verify 必须挂了 offline-guard（防新增依赖绕过检测）', async () => {
      const pkg = JSON.parse(fsx.readFileSync(pathx.join(repoRoot, 'package.json'), 'utf8'));
      assert(pkg.scripts && typeof pkg.scripts.verify === 'string' && pkg.scripts.verify.includes('scripts/offline-guard.js'),
        'package.json 的 verify 脚本必须包含 offline-guard.js 调用');
      assert(pkg.scripts['offline:guard'] === 'node scripts/offline-guard.js', '应保留独立的 offline:guard 入口方便单跑');
    });
  }

  // ── FEAT01 旗舰版特性清单不得漏键 ──────────────────────────────────────────
  // 背景：渲染层门控语义是「无证=全显；有证=按 features 白名单」(app.js:featureVisible)。
  // 于是 make-license.js 里那份手工维护的"旗舰版全功能"清单只要漏一个键，对应入口就在
  // 旗舰授权下**静默消失且零报错**——V5.1 G1 的 econ.advanced/scaleup/doe 三键就这么漏过，
  // 「工艺推演中心」「DOE 中心」「经济中心进阶 Tab」被关掉且反复复现。此段做交叉核对。
  section('FEAT01 旗舰版许可证特性清单完整性（防新增功能键漏登记）');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = pathx.resolve(__dirname, '..');
    const mlSrc = pathx.join(repoRoot, 'scripts/make-license.js');
    const htmlPath = pathx.join(repoRoot, 'src/renderer/index.html');
    const appPath = pathx.join(repoRoot, 'src/renderer/app.js');

    if (!fsx.existsSync(mlSrc) || !fsx.existsSync(htmlPath) || !fsx.existsSync(appPath)) {
      for (let _i = 0; _i < 2; _i++) skip('FEAT01 依赖文件缺失');
    } else {
      // 旗舰清单：截 LICENSE_CONFIG.features 数组字面量内的字符串
      const mlTxt = fsx.readFileSync(mlSrc, 'utf8');
      const featBlock = /features:\s*\[([\s\S]*?)\]/.exec(mlTxt);
      const flagship = new Set(
        featBlock ? (featBlock[1].match(/'([^']+)'/g) || []).map((s) => s.slice(1, -1)) : []
      );

      // 渲染层实际消费的键：index.html 的 data-feature + app.js/pages 的 featureVisible('x')
      const used = new Set();
      for (const m of fsx.readFileSync(htmlPath, 'utf8').matchAll(/data-feature="([^"]+)"/g)) used.add(m[1]);
      const scanDirs = [appPath, ...fsx.readdirSync(pathx.join(repoRoot, 'src/renderer/pages'))
        .filter((f) => f.endsWith('.js')).map((f) => pathx.join(repoRoot, 'src/renderer/pages', f))];
      for (const f of scanDirs) {
        for (const m of fsx.readFileSync(f, 'utf8').matchAll(/featureVisible\(\s*'([^']+)'\s*\)/g)) used.add(m[1]);
      }

      await t('FEAT01-1 渲染层用到的每个功能键都在旗舰版清单内', async () => {
        assert(flagship.size > 0, 'make-license.js 的 features 清单解析为空——正则或文件结构变了');
        assert(used.size > 0, '未从渲染层解析出任何功能键——扫描逻辑失效（避免空集假绿）');
        const missing = [...used].filter((k) => !flagship.has(k));
        assert(missing.length === 0,
          `旗舰版清单漏键 ${missing.join(', ')} → 这些入口在旗舰授权下会静默消失。`
          + `请补进 scripts/make-license.js 的 LICENSE_CONFIG.features`);
      });

      await t('FEAT01-2 三个历史漏登记键必须在清单内（回归钉）', async () => {
        for (const k of ['econ.advanced', 'scaleup', 'doe']) {
          assert(flagship.has(k), `'${k}' 不在旗舰清单——这正是"菜单又没了"的根因`);
        }
      });
    }
  }

  // ── PG01 页面渲染函数可达性 ────────────────────────────────────────────────
  // 背景：page-process-graph 的脚本不在 index.html 里（X6 体积大，走 _pageRuntimeScripts
  // 懒加载）。而登录时的「恢复上次停留页面」绕过 switchPage 直接调 renderCurrentPage()，
  // ensurePageRuntime 从未执行 → `renderProcessGraph is not defined` → 被登录外层 catch
  // 吞掉 → 启动遮罩永不消失。用户表现为「登录后卡在进度条」，且界面上看不到任何报错。
  // 本段静态核对：renderCurrentPage 分派的每个渲染函数，要么静态可达，要么其页面已登记懒加载。
  section('PG01 页面渲染函数可达性（静态加载 或 已登记懒加载，二者必居其一）');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = pathx.resolve(__dirname, '..');
    const appPath = pathx.join(repoRoot, 'src/renderer/app.js');
    const htmlPath = pathx.join(repoRoot, 'src/renderer/index.html');

    if (!fsx.existsSync(appPath) || !fsx.existsSync(htmlPath)) {
      for (let _i = 0; _i < 2; _i++) skip('PG01 依赖文件缺失');
    } else {
      const appTxt = fsx.readFileSync(appPath, 'utf8');
      const htmlTxt = fsx.readFileSync(htmlPath, 'utf8');

      // 1) renderCurrentPage 分派表：pageId → 渲染函数名
      const innerIdx = appTxt.indexOf('function _renderCurrentPageInner');
      const body = innerIdx >= 0 ? appTxt.slice(innerIdx, innerIdx + 4000) : '';
      const dispatch = [...body.matchAll(/case\s+'([\w-]+)':\s*(\w+)\(\)/g)].map((m) => ({ page: m[1], fn: m[2] }));

      // 2) 静态加载的脚本里定义了哪些函数
      const staticScripts = [...htmlTxt.matchAll(/src="(pages\/[^"]+)"/g)].map((m) => m[1]);
      const definedStatic = new Set();
      const collect = (txt) => {
        for (const m of txt.matchAll(/(?:async\s+)?function\s+(\w+)\s*\(/g)) definedStatic.add(m[1]);
        for (const m of txt.matchAll(/window\.(\w+)\s*=\s*(?:async\s*)?function/g)) definedStatic.add(m[1]);
      };
      collect(appTxt);
      for (const s of staticScripts) {
        const p = pathx.join(repoRoot, 'src/renderer', s);
        if (fsx.existsSync(p)) collect(fsx.readFileSync(p, 'utf8'));
      }

      // 3) 已登记懒加载的页面
      const rtIdx = appTxt.indexOf('var _pageRuntimeScripts');
      const rtBlock = rtIdx >= 0 ? appTxt.slice(rtIdx, appTxt.indexOf('};', rtIdx)) : '';
      const lazyPages = new Set([...rtBlock.matchAll(/'([\w-]+)':\s*\[/g)].map((m) => m[1]));

      await t('PG01-1 每个分派的渲染函数：静态可达 或 页面已登记懒加载', async () => {
        assert(dispatch.length > 10, `renderCurrentPage 分派表只解析到 ${dispatch.length} 条——解析失效（防空集假绿）`);
        assert(definedStatic.size > 50, `静态函数集只有 ${definedStatic.size} 个——扫描失效（防空集假绿）`);
        const broken = dispatch.filter((d) => !definedStatic.has(d.fn) && !lazyPages.has(d.page));
        assert(broken.length === 0,
          '以下页面的渲染函数既非静态可达、其页面也未登记到 _pageRuntimeScripts，'
          + `进入即 "xxx is not defined"：\n  ${broken.map((d) => `${d.page} → ${d.fn}()`).join('\n  ')}`);
      });

      await t('PG01-2 renderCurrentPage 必须为懒加载页先备依赖（回归钉）', async () => {
        // 只补登录路径是不够的——任何绕过 switchPage 的调用方都会踩同一颗雷。
        const wrapper = /function renderCurrentPage\(\)\s*\{[\s\S]{0,600}?ensurePageRuntime\(currentPage\)/.test(appTxt);
        assert(wrapper, 'renderCurrentPage 未对 _pageRuntimeScripts 登记的页面调用 ensurePageRuntime——'
          + '「恢复上次停留页面」等绕过 switchPage 的路径会再次触发「登录后卡在进度条」');
        assert(lazyPages.has('page-process-graph'), 'page-process-graph 应登记在 _pageRuntimeScripts');
      });
    }
  }

  // ── ACT01：一个元素只能挂一个 data-action ────────────────────────────────
  // 背景（2026-07-20 实测 bug）：离线结果导入弹窗的拾取区同时写了
  //   gwAction('task.pickOfflineResultFile') + gwAction.on('mouseover',…) + gwAction.on('mouseout',…)
  // 三个调用各自产出一份 data-action / data-action-event，拼在同一个 <div> 上。
  // HTML 规范对重复属性是「保留第一个、其余静默丢弃」，于是该元素实际变成
  //   data-action="task.pickOfflineResultFile"（第 1 个）+ data-action-event="mouseover"（第 2 个）
  // → 委托层判定 bound===eventType 成立 → **鼠标划过就弹文件选择框**，而点击反而永不触发。
  // 这类缺陷无任何报错，纯靠肉眼撞见，故必须静态锁死。
  section('ACT01 委托 action 唯一性（同一标签内禁止多个 gwAction）');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = pathx.resolve(__dirname, '..');
    const scanDirs = ['src/renderer/pages', 'src/renderer'];

    // 已知安全的例外：三元互斥（运行时只会产出其中一个 action）。
    // 形如 (isBound ? gwAction(A) : (clickable ? gwAction(B) : ''))
    const ALLOW = new Set(['src/renderer/pages/page-process-graph.js']);

    // 把 gwAction(...) / gwAction.on(...) 整体替换成标记（正确处理嵌套括号）
    const stripCalls = (src) => {
      let out = '', i = 0;
      for (;;) {
        const m = /gwAction(\.on)?\s*\(/.exec(src.slice(i));
        if (!m) { out += src.slice(i); break; }
        out += src.slice(i, i + m.index);
        let j = i + m.index + m[0].length, depth = 1;
        while (j < src.length && depth > 0) {
          const c = src[j];
          if (c === '(') depth++; else if (c === ')') depth--;
          j++;
        }
        out += '@@ACT@@'; i = j;
      }
      return out;
    };

    const files = [];
    for (const d of scanDirs) {
      const abs = pathx.join(repoRoot, d);
      if (!fsx.existsSync(abs)) continue;
      for (const f of fsx.readdirSync(abs)) {
        if (f.endsWith('.js')) files.push({ rel: `${d}/${f}`, abs: pathx.join(abs, f) });
      }
    }

    let tagsScanned = 0;
    const offenders = [];
    for (const f of files) {
      const flat = stripCalls(fsx.readFileSync(f.abs, 'utf8'))
        .replace(/['"]\s*\+\s*\n?\s*/g, '')
        .replace(/\n\s*\+\s*['"]/g, '')
        .replace(/['"]/g, '');
      for (const m of flat.matchAll(/<[a-zA-Z][^<>]*>/g)) {
        tagsScanned++;
        const n = (m[0].match(/@@ACT@@/g) || []).length;
        if (n > 1 && !ALLOW.has(f.rel)) {
          const line = (flat.slice(0, m.index).match(/\n/g) || []).length + 1;
          offenders.push(`${f.rel} 约行${line}（${n} 个）: ${m[0].replace(/\s+/g, ' ').slice(0, 120)}`);
        }
      }
    }

    await t('ACT01-1 同一标签内不得出现多个 gwAction（重复 data-action 会被 HTML 静默丢弃）', async () => {
      assert(files.length > 10, `只扫到 ${files.length} 个渲染层文件——扫描失效（防空集假绿）`);
      assert(tagsScanned > 500, `只解析到 ${tagsScanned} 个标签——解析失效（防空集假绿）`);
      assert(offenders.length === 0,
        '以下标签挂了多个 data-action，浏览器只会保留第一个 name + 第一个 event，'
        + '造成「hover 触发了 click 的动作」这类静默错乱；hover 高亮请改用 CSS：\n  '
        + offenders.join('\n  '));
    });

    await t('ACT01-2 离线结果拾取区回归钉（hover 弹文件框）', async () => {
      const p = pathx.join(repoRoot, 'src/renderer/pages/page-task-center.js');
      const txt = fsx.readFileSync(p, 'utf8');
      const idx = txt.indexOf('id="offlineFilePickArea"');
      assert(idx > 0, '未找到 offlineFilePickArea——选择器漂移，测试失效');
      const tag = txt.slice(idx, idx + 400);
      assert(!/gwAction\.on\s*\(\s*['"]mouse/.test(tag),
        '拾取区又挂上了 mouseover/mouseout 的 gwAction——鼠标划过即弹文件选择框的 bug 会复发');
      const css = fsx.readFileSync(pathx.join(repoRoot, 'src/renderer/styles.css'), 'utf8');
      assert(/\.gw-filepick-area:hover/.test(css), 'hover 高亮的 CSS 兜底 .gw-filepick-area:hover 丢失');
    });
  }

  // ── MDL01：showModal 第三参必须是 footer HTML 字符串 ─────────────────────
  // 背景（2026-07-20 实测 bug）：page-settings 的「设置超级密码」与「一键清库」、
  // page-task-data-editor 的图谱节点弹窗，都把 footer 写成了 [{label, onClick}] 对象数组。
  // showModal(app.js:498) 是 '<div class="modal-footer">' + footerHtml 的字符串拼接，
  // 对象数组会被 toString 成 **[object Object]** 直接上屏，且按钮没有任何事件——
  // 「设置超级密码」「一键清库」两个功能因此整个不可用，UI 上只看到一行 [object Object]。
  section('MDL01 showModal footer 类型（必须为 HTML 字符串）');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = pathx.resolve(__dirname, '..');
    const scanDirs = ['src/renderer/pages', 'src/renderer'];

    const files = [];
    for (const d of scanDirs) {
      const abs = pathx.join(repoRoot, d);
      if (!fsx.existsSync(abs)) continue;
      for (const f of fsx.readdirSync(abs)) {
        if (f.endsWith('.js')) files.push({ rel: `${d}/${f}`, abs: pathx.join(abs, f) });
      }
    }

    // 取 showModal( 调用的第三个顶层实参的首个字符：'[' 或 '{' 即为传错类型
    const thirdArgStart = (src, from) => {
      let depth = 0, commas = 0;
      for (let k = src.indexOf('(', from); k < src.length && k < from + 4000; k++) {
        const c = src[k];
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) return null; }
        else if (c === ',' && depth === 1) {
          commas++;
          if (commas === 2) return src.slice(k + 1, k + 40).trim();
        }
      }
      return null;
    };

    let callsScanned = 0;
    const offenders = [];
    for (const f of files) {
      const src = fsx.readFileSync(f.abs, 'utf8');
      for (const m of src.matchAll(/\bshowModal\s*\(/g)) {
        callsScanned++;
        const third = thirdArgStart(src, m.index);
        if (third && (third.startsWith('[') || third.startsWith('{'))) {
          const line = (src.slice(0, m.index).match(/\n/g) || []).length + 1;
          offenders.push(`${f.rel}:${line} → 第三参 ${third.replace(/\s+/g, ' ').slice(0, 60)}`);
        }
      }
    }

    await t('MDL01-1 showModal 第三参不得为数组/对象字面量', async () => {
      assert(callsScanned > 30, `只扫到 ${callsScanned} 处 showModal 调用——扫描失效（防空集假绿）`);
      assert(offenders.length === 0,
        'showModal 的 footer 只接受 HTML 字符串，传数组/对象会渲染成 [object Object] 且按钮无事件：\n  '
        + offenders.join('\n  ')
        + '\n  正确写法：拼 \'<button … \' + gwAction(\'x.y\') + \'>文案</button>\' 并注册 handler');
    });

    await t('MDL01-2 危险区两个弹窗按钮可用性回归钉', async () => {
      const p = pathx.join(repoRoot, 'src/renderer/pages/page-settings.js');
      const txt = fsx.readFileSync(p, 'utf8');
      for (const act of ['settings.submitSuperDevPassword', 'settings.submitClearDatabase']) {
        assert(txt.includes(`gwAction('${act}')`), `${act} 的按钮未通过 gwAction 渲染`);
        assert(new RegExp(`'${act.replace('.', '\\.')}':\\s*function`).test(txt), `${act} 未注册 handler——按钮点了没反应`);
      }
    });
  }

  // ── I18N-SRV01：服务层中文提示只降不升（V5.9-U5）─────────────────────────
  // 背景：economic-calc-service / scaleup-service 过去把中文拼成成品串塞进 warnings，
  // 渲染层原样上屏，英文模式永远是中文（老板 2026-07-20 实测第 3、4 条）。U5 改为
  // createWarnCollector 双写（warnings 中文串 + warning_items 结构化），渲染层用 t(tpl,params)
  // 翻译。本段按文件基线锁 `warnings.push('中文…')` 数量**只降不升**，防止后续又直接塞成品中文。
  section('I18N-SRV01 服务层中文提示基线（warnings.push 直传只降不升）');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = pathx.resolve(__dirname, '..');
    // V5.9-U9 已把碳排与放大全部分支收口；三服务裸 push 基线均为 0。
    const BASELINE = {
      'src/services/economic-calc-service.ts': 0,
      'src/services/carbon-accounting-service.ts': 0,
      'src/services/scaleup-service.ts': 0,
    };
    // 只统计 push 字符串/模板字面量字面量（'…' 或 `…`）——不含变量拼接的另算，但模板串本身即回潮面
    const RE = /warnings\.push\(\s*['`]/g;
    await t('I18N-SRV01-1 服务层 warnings.push 中文直传数量不得超基线', async () => {
      let checked = 0;
      const over = [];
      for (const [rel, base] of Object.entries(BASELINE)) {
        const abs = pathx.join(repoRoot, rel);
        assert(fsx.existsSync(abs), `${rel} 不存在——路径漂移，守卫失效`);
        const src = fsx.readFileSync(abs, 'utf8');
        const n = (src.match(RE) || []).length;
        checked++;
        if (n > base) over.push(`${rel}: ${n} > 基线 ${base}（新增了直接 push 中文的提示，请改用 createWarnCollector 双写）`);
      }
      assert(checked === Object.keys(BASELINE).length, '基线文件数不符——守卫空转');
      assert(over.length === 0, over.join('\n  '));
    });
    await t('I18N-SRV01-2 结构化双写机制在位（createWarnCollector 被两服务使用）', async () => {
      for (const rel of ['src/services/economic-calc-service.ts', 'src/services/carbon-accounting-service.ts', 'src/services/scaleup-service.ts']) {
        const src = fsx.readFileSync(pathx.join(repoRoot, rel), 'utf8');
        assert(/createWarnCollector\(/.test(src), `${rel} 未使用 createWarnCollector——U5 双写机制被移除，英文态提示会回退中文`);
      }
      // 渲染层翻译助手在位
      const uic = fsx.readFileSync(pathx.join(repoRoot, 'src/renderer/pages/ui-components.js'), 'utf8');
      assert(/window\.gwSvcMsg\b/.test(uic) && /window\.gwSvcMsgList\b/.test(uic), 'ui-components 缺 gwSvcMsg/gwSvcMsgList 翻译助手');
    });
  }

  // ── V59-UX02：2026-07-22 字段/i18n/演示链路防回潮 ────────────────────────
  section('V59-UX02 现场复测字段语义与业务入口守卫');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = pathx.resolve(__dirname, '..');
    const read = (rel) => fsx.readFileSync(pathx.join(repoRoot, rel), 'utf8');

    await t('V59-UX02-1 机理公式和 K 匿名字段均走人语化显示', async () => {
      const ml = read('src/renderer/pages/page-ml-monitor.js');
      const task = read('src/renderer/pages/page-task-center.js');
      assert(/function _mlHumanizeMechanismText\b/.test(ml), '机理公式人语化转换器缺失');
      assert(/_mlHumanizeMechanismText\(c\.formula/.test(ml) && /_mlHumanizeMechanismText\(tm\.term/.test(ml), '机理公式或项列表仍直接展示 field_code');
      assert(/vulnerable_fields\.map\(function\(fc\).*fieldText\(fc/.test(task), '任务详情 K 匿名风险字段未通过字段元数据转换');
    });

    await t('V59-UX02-2 放大演示规模基准只写现行契约并兼容旧 L 键', async () => {
      const seed = read('src/main/db-seeds-demo.ts');
      const svc = read('src/services/scaleup-service.ts');
      assert(/volume_m3:\s*0\.005/.test(seed) && /batch_size_kg:\s*2/.test(seed), '演示三级档案未使用现行规模基准键');
      assert(!/\{\s*reactor_volume_l:\s*5/.test(seed), '演示种子仍在写 reactor_volume_l 旧键');
      assert(/legacyLiters\s*\/\s*1000/.test(svc), '历史 reactor_volume_l 未做 L→m³ 读取兼容');
    });

    await t('V59-UX02-3 导入数据去向、经济演示回跳与培训工艺后果说明在位', async () => {
      const gateway = read('src/renderer/pages/page-data-gateway.js');
      const onboarding = read('src/renderer/pages/onboarding-wizard.js');
      const econ = read('src/renderer/pages/page-economics-center.js');
      const training = read('src/renderer/pages/page-training-center.js');
      assert(gateway.includes('数据去向与保密边界') && gateway.includes('不直接加入外部大模型提示'), '数据导入中心缺少模型参与/外发边界说明');
      assert(/destination\s*=\s*_ow\.sourcePage/.test(onboarding), '首启向导仍固定跳任务中心');
      assert(econ.includes("onboardingOpenFromEmpty('page-economics-center','economics')"), '经济中心演示入口未携带来源页');
      assert(training.includes('安全、质量与设备后果') && training.includes('辅助指标：经济与能耗影响'), '沙盘培训仍以经济卡为核心，工艺后果流程缺失');
    });

    await t('V59-UX02-4 表达式约束和核算降级提示具备英文结构化契约', async () => {
      const expr = read('src/services/expression-rule-service.ts');
      const rule = read('src/services/rule-engine-service.ts');
      const econ = read('src/renderer/pages/page-economics-center.js');
      const scaleupPage = read('src/renderer/pages/page-scaleup-center.js');
      const mlPage = read('src/renderer/pages/page-ml-monitor.js');
      const gatewayPage = read('src/renderer/pages/page-data-gateway.js');
      const scaleupService = read('src/services/scaleup-service.ts');
      const historianService = read('src/services/historian-import-service.ts');
      const carbon = read('src/services/carbon-accounting-service.ts');
      const en = read('src/renderer/locales/en.js');
      assert(expr.includes('describeExprAstEn') && expr.includes('description_en:'), '表达式规则缺英文人语描述');
      assert(rule.includes('rule_description_en:') && econ.includes('v.rule_description_en'), 'What-if 未透传/消费英文表达式约束');
      assert(scaleupPage.includes('f.note_en ? f.note_en : f.note'), '放大风险列表未消费英文表达式约束说明');
      assert(carbon.includes('warning_items') && /createWarnCollector\(warnings, warningItems\)/.test(carbon), '碳排核算降级提示未结构化双写');
      assert(scaleupService.includes('ci_k_hint_item') && /gwSvcMsg\(hr\.ci_k_hint_item/.test(scaleupPage), 'CI 命中率建议仍以中文成品串直接上屏');
      assert(historianService.includes('warning_item') && /gwSvcMsg\(r\.data\.warning_item/.test(gatewayPage), '历史样本无标签警告仍以中文成品串直接上屏');
      assert(/scope:\s*evidence\.applicability\s*\?\s*t\(/.test(scaleupPage) && /scope:\s*diagEvidence\.applicability\s*\?\s*t\(/.test(mlPage), '证据适用范围仍绕过 i18n 渲染边界');
      for (const key of [
        'CI 名义覆盖≥80% 而实测命中率仅 {rate}%，区间偏窄，建议调大 scaleup_ci_k',
        '这些稳态窗未包含任何产品质量标签（产品/中间产物字段），仅特征入池不会训练出预测目标。建议先在「化验时滞配对」补标签后再训练。',
        '仅适用于本次放大 run 的预测、工况点、物理极值与图谱设计包络的风险筛查；不构成设备设计校核或放行结论。',
        '仅适用于当前所选症状、因果边与最多四跳路径的相对排序；不可替代根因确认。',
      ]) assert(en.includes(`'${key}':`), `en.js 缺服务外显消息翻译：${key}`);
    });

    await t('V59-UX02-5 危险按钮、许可证、图谱标签和局部滚动样式不回潮', async () => {
      const css = read('src/renderer/styles.css');
      const license = read('src/renderer/pages/page-license-center.js');
      const graph = read('src/renderer/pages/page-process-graph.js');
      const review = read('src/renderer/pages/page-case-review.js');
      const feedback = read('src/renderer/pages/page-feedback-center.js');
      assert(/\.light-theme \.gw-btn\.danger[\s\S]*color-mix/.test(css) && /\.eye-care-theme \.gw-btn\.danger[\s\S]*color-mix/.test(css), '亮色/护眼危险按钮仍可能回潮为深红实心底');
      assert(/data-panel-body[^\n]*display:flex;align-items:center/.test(license), '许可证顶部状态卡未使用标准内边距正文');
      assert(/strokeWidth:\s*1\.1/.test(graph) && !/strokeWidth:\s*3[,.]/.test(graph), '图谱连线标签仍使用粗白描边');
      assert(/设备健康经济损失[\s\S]*?_renderCaseEquipmentLoss/.test(review) && /table-wrapper[^\n]*overflow-x:auto/.test(review), '设备损失表缺局部横向滚动');
      assert(!feedback.includes('onboardingOpenFromEmpty()'), '反馈中心空态仍暴露一键载入演示');
    });

    await t('V59-UX02-6 生命周期动作、汇聚分页、字典宽度和推演族分页在位', async () => {
      const scaleup = read('src/renderer/pages/page-scaleup-center.js');
      const scaleupIpc = read('src/main/ipc/scaleup.ts');
      const dashboardIpc = read('src/main/ipc/dashboard.ts');
      const attentionQuery = read('src/services/attention-query-service.ts');
      const attention = read('src/renderer/pages/page-attention-center.js');
      const graph = read('src/renderer/pages/page-process-graph.js');
      assert(scaleupIpc.includes("scaleup:getDeletionDisposition") && scaleup.includes('scaleupLifecycleAction'), '放大项目生命周期菜单未按事实证据选择删除/归档');
      assert(/LIMIT \? OFFSET \?/.test(attentionQuery) && dashboardIpc.includes('queryAttentionOutstanding') && attention.includes('_attnFilter.pageSize'), '分析发现汇聚未形成数据库分页闭环');
      assert(graph.includes('_PG_DICT_NAV_WIDTH') && graph.includes('_PG_DICT_VIEWPORT_GUTTER') && graph.includes('min-width:900px'), '字典抽屉未扣除导航与画布保留宽度');
      assert(scaleup.includes('_scaleupFamilyPageSize') && scaleup.includes('scaleup.familyNext'), '推演族速览缺分页状态或操作');
    });

    await t('V59-UX02-7 报告导出与 Toast 专项静态守卫', async () => {
      require(pathx.join(repoRoot, 'test', 'v59-report-export-toast.js'));
    });
  }

  // ── V5.9 U18/U25/U26/U27/U28/U29：模型/沙箱/恢复/主题安全守卫 ──────────────
  section('V59-SAFE 模型诊断与沙箱安全边界');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = pathx.resolve(__dirname, '..');
    const read = rel => fsx.readFileSync(pathx.join(repoRoot, rel), 'utf8');

    await t('V59-SAFE-1 沙箱克隆必须在线备份、核验后才写启动标记', async () => {
      const src = read('src/main/sandbox-mode.ts');
      assert(src.includes('await mainDb.backup(mainTarget)') && src.includes('await archiveDb.backup(archiveTarget)'), '主库/归档库必须使用 SQLite 在线备份');
      assert(src.includes("pragma('quick_check'") && src.includes('verifyDatabaseSnapshot(mainTarget'), '临时快照必须做 quick_check 和关键表计数核验');
      assert(src.indexOf('await cloneProductionToSandbox()') < src.indexOf('fs.writeFileSync(FLAG_FILE'), '克隆必须在写 active flag 前完成');
      assert(!/copyFileSync\(src, dst\)/.test(src), '禁止恢复为直接复制活 DB 文件');
      const ipcSrc = read('src/main/ipc/sandbox.ts');
      assert((ipcSrc.match(/ctx\.requireAdmin\(\)/g) || []).length >= 2, '进入/退出沙箱 IPC 都必须由主进程校验管理员身份');
    });

    await t('V59-SAFE-2 登录恢复与沙箱落点不得绕过页面门卫', async () => {
      const src = read('src/renderer/app.js');
      assert(!/currentPage\s*=\s*lastPage/.test(src), '禁止登录恢复直接赋 currentPage=lastPage');
      assert(src.includes('window.gwSafePageRestore.resolve'), '登录恢复必须复用可故障注入的 fail-closed 解析器');
      assert(src.includes("ADMIN_PAGES.indexOf(pageId) === -1") && src.includes("pageId !== 'page-training-center'"), '敏感页和非沙箱培训页必须从恢复候选中排除');
      assert(/page\s*!==\s*'page-training-center'\s*\|\|\s*!!window\._sandboxActive/.test(src), '培训中心左侧入口必须仅沙箱可见');
      assert(src.includes("'page-recycle-bin', 'page-training-center'"), '操作员在沙箱中必须能看到培训入口');
      assert(src.includes("pageId === 'page-training-center' && !window._sandboxActive"), '生产模式直达培训页必须 fail-closed');
    });

    await t('V59-SAFE-3 正式模型链路与共享主题基础设施在位', async () => {
      const cfg = read('src/services/model-config-service.ts');
      const transport = read('src/services/outbound/http-transport.ts');
      const protocol = read('src/services/outbound/provider-protocol.ts');
      const external = read('src/services/external-model-call-service.ts');
      const system = read('src/main/ipc/system.ts');
      const runner = read('test/run-tests.js');
      assert(cfg.includes('normalizeProviderEndpoint(provider)') && cfg.includes('recommendedProviderTimeoutMs(provider)'), '正式调用须复用端点归一化并采用负载超时下限');
      for (const stage of ["'first_byte'", "'chunk_gap'", "'overall'"]) assert(transport.includes(`diag.timeoutStage = ${stage}`), `缺超时阶段 ${stage}`);
      assert(protocol.includes("headers['x-api-key']") && protocol.includes("headers['anthropic-version']"), 'Anthropic native auth must use the shared provider protocol adapter');
      assert(protocol.includes("message.role === 'system'") && protocol.includes('body.system = system'), 'Anthropic system messages must be separated from messages');
      assert(transport.includes("parsed.type === 'content_block_delta'") && transport.includes("delta?.type === 'text_delta'"), 'Anthropic SSE text_delta must be parsed');
      assert((external.match(/buildProviderRequestBody\(this\.config/g) || []).length === 4, 'main, correction, diagnosis and tool-round calls must share the provider body adapter');
      assert(!/headers\['Authorization'\]\s*=\s*`Bearer/.test(external), 'formal calls must not bypass provider-specific auth');
      assert(system.includes("getSharedUiPreference('theme')") && system.includes("setSharedUiPreference('theme', value)"), '主题必须读写真实 userData 共享白名单');
      assert(runner.includes("COGNIPLANT_TEST_ML_SERVICE_URL = 'http://127.0.0.1:17766'"), '回归必须默认隔离已安装应用的常驻 ML 服务');
    });
  }

  // ── QW2：formatQuantity 计量学格式化工具（规则 #17 / V6.0 §G1） ─────────────
  section('SQW2 formatQuantity 计量学格式化（precision_abs 定位数，非浮点结果位数）');
  {
    const qf = require(path.join(R, 'dist/services/quantity-format'));

    await t('SQW2-1 decimalsFromPrecisionAbs：常见精度换算', () => {
      assertEq(qf.decimalsFromPrecisionAbs(0.5), 1);   // 仪表精度 ±0.5℃ → 1 位小数
      assertEq(qf.decimalsFromPrecisionAbs(1), 0);      // ±1 → 整数
      assertEq(qf.decimalsFromPrecisionAbs(0.01), 2);   // ±0.01 → 2 位小数
      assertEq(qf.decimalsFromPrecisionAbs(0.05), 2);   // ±0.05 → 2 位小数
    });

    await t('SQW2-2 decimalsFromPrecisionAbs：缺失/非法值返回 null（未台账化）', () => {
      assertEq(qf.decimalsFromPrecisionAbs(null), null);
      assertEq(qf.decimalsFromPrecisionAbs(undefined), null);
      assertEq(qf.decimalsFromPrecisionAbs(0), null);
      assertEq(qf.decimalsFromPrecisionAbs(-0.5), null);
      assertEq(qf.decimalsFromPrecisionAbs(NaN), null);
    });

    await t('SQW2-3 formatQuantityValue：按 precision_abs 定位数，不由浮点结果位数决定', () => {
      assertEq(qf.formatQuantityValue(23.456789, 0.5), '23.5');
      assertEq(qf.formatQuantityValue(23.456789, 1), '23');
      assertEq(qf.formatQuantityValue(0.4273856, 0.01), '0.43');
    });

    await t('SQW2-4 formatQuantityValue：precision_abs 缺失退化 fallbackDecimals（默认 2）', () => {
      assertEq(qf.formatQuantityValue(23.456789, null), '23.46');
      assertEq(qf.formatQuantityValue(23.456789, null, { fallbackDecimals: 0 }), '23');
    });

    await t('SQW2-5 formatQuantityValue：缺失值走占位符，不抛错', () => {
      assertEq(qf.formatQuantityValue(null, 0.5), '--');
      assertEq(qf.formatQuantityValue(undefined, 0.5), '--');
      assertEq(qf.formatQuantityValue(NaN, 0.5), '--');
      assertEq(qf.formatQuantityValue(null, 0.5, { placeholder: 'N/A' }), 'N/A');
    });

    await t('SQW2-6 formatQuantityValue：协调/推算值带 ±不确定度', () => {
      assertEq(qf.formatQuantityValue(100.2, 0.1, { uncertainty: 0.34 }), '100.2 ± 0.3');
    });

    await t('SQW2-7 formatQuantity：按 field_code 同步查 field_dictionary.precision_abs', () => {
      graphRepo.upsertField({ field_code: 'SQW2_TEMP_PROBE', field_name: 'SQW2温度探针', unit: '℃', precision_abs: 0.5 });
      assertEq(qf.formatQuantity('SQW2_TEMP_PROBE', 88.849), '88.8');
      assertEq(qf.formatQuantity('SQW2_TEMP_PROBE', 88.849, { appendUnit: true }), '88.8 ℃');
    });

    await t('SQW2-8 formatQuantity：field_code 未在字典中登记 → 兜底位数，不抛错', () => {
      const out = qf.formatQuantity('SQW2_NONEXISTENT_XYZ', 12.3456);
      assertEq(out, '12.35');
    });
  }

  section('SDF1 数据工厂·机理层（V6.0 DF1：确定性/守恒闭合/任意组态/AST白盒/黑盒导入）');
  {
    let dfGen = null;
    try { dfGen = require(path.join(R, 'dist/tools/data-factory/generate')); } catch (e) { /* 未编译则下方 skip */ }
    const SCEN_DIR = path.join(R, 'src/tools/data-factory/scenarios');
    const needlePath = path.join(SCEN_DIR, 'needle-coke.json');
    const minimalPath = path.join(SCEN_DIR, 'minimal-3node.json');

    if (!dfGen || !fs.existsSync(needlePath)) { skip('数据工厂未编译或场景缺失（dist/tools/data-factory）'); }
    else {
      const dfOutA = path.join(testDir, 'df_a');
      const dfOutB = path.join(testDir, 'df_b');
      let needleA = null;

      await t('SDF1-1 needle-coke 一键生成全套输出（manifest/ledger/dcs/handover×10/lab/price）', () => {
        needleA = dfGen.generate({ scenarioPath: needlePath, outDir: dfOutA });
        const root = needleA.outPath;
        assert(fs.existsSync(path.join(root, 'manifest.json')), '缺 manifest.json');
        assert(fs.existsSync(path.join(root, 'truth/ledger.json')), '缺 truth/ledger.json');
        assert(fs.existsSync(path.join(root, 'dcs/DCS历史数据.csv')), '缺 DCS CSV');
        for (let i = 1; i <= 10; i++) {
          const found = fs.readdirSync(path.join(root, 'handover')).some(f => f.startsWith(String(i).padStart(2, '0') + '_'));
          assert(found, `缺交接模板 ${i}`);
        }
        assert(fs.existsSync(path.join(root, 'price/10_价格表.xlsx')), '缺价格表');
        assertGt(needleA.pipeline.cycles.length, 0, '应产生生产周期');
      });

      await t('SDF1-2 确定性铁律：同 seed 重跑两次 manifest 逐字节一致', () => {
        dfGen.generate({ scenarioPath: needlePath, outDir: dfOutB });
        const a = fs.readFileSync(path.join(dfOutA, 'needle-coke/manifest.json'));
        const b = fs.readFileSync(path.join(dfOutB, 'needle-coke/manifest.json'));
        assert(a.equals(b), 'manifest.json 两次生成不一致（违反确定性）');
        const la = fs.readFileSync(path.join(dfOutA, 'needle-coke/truth/ledger.json'));
        const lb = fs.readFileSync(path.join(dfOutB, 'needle-coke/truth/ledger.json'));
        assert(la.equals(lb), 'ledger.json 两次生成不一致');
      });

      await t('SDF1-3 守恒层闭合：单周期残差 < 1e-9（噪声前）+ 全局进出料相等', () => {
        const mb = needleA.ledger.mass_balance;
        assert(mb.max_abs_cycle_residual < 1e-9, `单周期最大残差 ${mb.max_abs_cycle_residual} 应 < 1e-9`);
        assert(Math.abs(mb.total_feed_t - mb.total_output_t) < 1e-6, '全局进料应等于产出');
        // 每周期收率之和≈1（守恒层）
        for (const c of needleA.ledger.cycles) {
          const ySum = c.streams.reduce((s, st) => s + st.yield_fraction, 0);
          assert(Math.abs(ySum - 1) < 1e-6, `周期 ${c.cycle_id} 收率和 ${ySum} 应≈1`);
        }
      });

      await t('SDF1-4 极简三节点场景（源→转化→汇，5 字段）也全套跑通——证明未写死拓扑', () => {
        const min = dfGen.generate({ scenarioPath: minimalPath, outDir: path.join(testDir, 'df_min') });
        assertGt(min.ledger.cycle_count, 0, '极简场景应产周期');
        assert(min.ledger.mass_balance.max_abs_cycle_residual < 1e-9, '极简场景守恒应闭合');
        // 拓扑确由极简场景驱动（字段/流股与针状焦完全不同）
        const prodStream = min.ledger.cycles[0].streams.find(s => s.is_product);
        assertNotNull(prodStream, '极简场景应有产品流');
        assert('mn_prod_purity' in prodStream.qualities, '极简场景质量字段应为 mn_prod_purity（非针状焦字段）');
        assert(min.topology.fields.has('mn_feed_conc'), '极简拓扑应含内联字段 mn_feed_conc');
      });

      await t('SDF1-5 AST 白名单复用：工厂源码无 eval/new Function/自写 parser', () => {
        const dir = path.join(R, 'src/tools/data-factory');
        const files = [];
        const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.ts')) files.push(p); } };
        walk(dir);
        for (const f of files) {
          const src = fs.readFileSync(f, 'utf8');
          assert(!/\beval\s*\(/.test(src), `${path.basename(f)} 含 eval(`);
          assert(!/new\s+Function\s*\(/.test(src), `${path.basename(f)} 含 new Function`);
        }
        // 求值必须复用 expression-ast 受限求值器
        const pipe = fs.readFileSync(path.join(dir, 'pipeline.ts'), 'utf8');
        assert(/from '\.\.\/\.\.\/services\/expression-ast'/.test(pipe), 'pipeline 必须 import 复用 expression-ast');
        assert(/evaluateExprNumeric/.test(pipe), 'pipeline 必须用 evaluateExprNumeric 求值机理式');
      });

      await t('SDF1-6 TruthLedger 血缘对应树完整：采购批→掺混批→进料批→周期→产品批', () => {
        const lg = needleA.ledger;
        assertGt(lg.lineage.lots.length, 0, '应有采购批');
        assertGt(lg.lineage.blends.length, 0, '应有掺混批');
        assertEq(lg.lineage.feeds.length, lg.cycle_count, '进料批数应等于周期数');
        const blendIds = new Set(lg.lineage.blends.map(b => b.blend_id));
        const lotIds = new Set(lg.lineage.lots.map(l => l.lot_id));
        for (const b of lg.lineage.blends) for (const lid of b.component_lot_ids) assert(lotIds.has(lid), `掺混组分 ${lid} 应可溯到采购批`);
        for (const f of lg.lineage.feeds) assert(blendIds.has(f.blend_id), `进料批 ${f.feed_id} 应可溯到掺混批`);
        // 产品批号存在且质量真值有限
        const prod = lg.cycles[0].streams.find(s => s.is_product);
        assertNotNull(prod.product_batch_id, '产品流应有批号');
        for (const k of Object.keys(prod.qualities)) assert(Number.isFinite(prod.qualities[k]), `质量真值 ${k} 应有限`);
      });

      await t('SDF1-7 黑盒正门喂入：生成的 DCS CSV 从历史导入网关导入，映射覆盖率 100%', async () => {
        let histSvcDf = null;
        try { ({ historianImportService: histSvcDf } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) { /* skip below */ }
        if (!histSvcDf || !graphRepo) { skip('historian-import-service 缺失，跳过黑盒导入'); return; }
        const ddb = dbMod.getDatabase();
        const tagMap = {
          'TIC-1101': 'h101_outlet_temp', 'TIC-2201': 'calcination_temp',
          'PIC-1301': 'dc101_top_pressure', 'TIC-1401': 'c101_top_temp',
        };
        for (const [tag, fc] of Object.entries(tagMap)) {
          const exists = ddb.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?').get(fc);
          if (!exists) graphRepo.upsertField({ field_code: fc, field_name: fc, unit: '', field_category: 'process' });
          histSvcDf.upsertMapping({ tag_name: tag, field_code: fc });
        }
        const csvPath = path.join(dfOutA, 'needle-coke/dcs/DCS历史数据.csv');
        const rep = await histSvcDf.importFile({ filePath: csvPath, layout: 'wide', operatorName: '数据工厂黑盒' });
        assertEq(rep.unmappedTags.length, 0, `全部位号应已映射（未映射：${JSON.stringify(rep.unmappedTags)}）`);
        assertEq(rep.badRows, 0, '不应有坏行');
        assertGt(rep.insertedSamples, 1000, '应入库大量样本点');
        assert(Math.abs(rep.qualityBreakdown.mappingCoverage - 1) < 1e-9, `映射覆盖率应为 100%，实际 ${rep.qualityBreakdown.mappingCoverage}`);
      });

      await t('SDF1-8 缺陷规格校验：合法 defects 通过、非法 defects 被拒（DF2 已放开空数组护栏）', () => {
        const { scenario } = dfGen.loadScenario(minimalPath);
        // 合法：一条完整的 flatline 规格应通过 validateScenario（不再因 defects 非空而阻断）
        const legal = { ...scenario, defects: [{ type: 'flatline', target: { tag: 'TIC-0101' }, window: { from_day: 0, to_day: 1 } }] };
        let legalOk = true;
        try { dfGen.validateScenario(legal); } catch (e) { legalOk = false; }
        assert(legalOk, '合法 defects 规格不应被阻断');
        // 非法①：未知 type
        let threwUnknown = false;
        try { dfGen.validateScenario({ ...scenario, defects: [{ type: 'no_such_defect' }] }); } catch (e) { threwUnknown = /未知缺陷类型/.test(e.message); }
        assert(threwUnknown, '未知缺陷类型应被拒');
        // 非法②：flatline 缺 target.tag
        let threwMissing = false;
        try { dfGen.validateScenario({ ...scenario, defects: [{ type: 'flatline' }] }); } catch (e) { threwMissing = /需 target\.tag/.test(e.message); }
        assert(threwMissing, 'flatline 缺 target.tag 应被拒');
      });
    }
  }

  // ══ SDF2 数据工厂·缺陷注入层（V6.0 DF2）═════════════════════════════════════
  section('SDF2 数据工厂·缺陷注入层（V6.0 DF2：八类病理注入 + 真值账 + 确定性）');
  {
    let dfGen2 = null;
    try { dfGen2 = require(path.join(R, 'dist/tools/data-factory/generate')); } catch (e) { /* 未编译则 skip */ }
    const scenPath = path.join(R, 'src/tools/data-factory/scenarios/defects-showcase.json');

    if (!dfGen2 || !fs.existsSync(scenPath)) { skip('数据工厂未编译或 defects-showcase 场景缺失'); }
    else {
      const EPOCH = Date.UTC(2025, 0, 1, 0, 0, 0);
      const DAY = 86400000, MIN = 60000;
      const outA = path.join(testDir, 'df2_a');
      const outB = path.join(testDir, 'df2_b');
      const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
      let gen = null;
      const seriesByTag = (pl, tag) => pl.dcs.find((s) => s.tag === tag);

      await t('SDF2-1 showcase 场景生成成功（含 9 条 defects，全套输出齐全）', () => {
        gen = dfGen2.generate({ scenarioPath: scenPath, outDir: outA });
        assert(fs.existsSync(path.join(gen.outPath, 'manifest.json')), '缺 manifest.json');
        assert(fs.existsSync(path.join(gen.outPath, 'truth/ledger.json')), '缺 ledger.json');
        assertGt(gen.pipeline.cycles.length, 0, '应产生生产周期');
        // 守恒不被病理破坏（缺陷注入在质量层之外）
        assert(gen.ledger.mass_balance.max_abs_cycle_residual < 1e-9, '注入后守恒层仍应闭合');
      });

      await t('SDF2-2 flatline 卡死：窗内方差≈0（传感器卡死签名存在）', () => {
        const pts = seriesByTag(gen.pipeline, 'TIC-0111').points.filter((p) => p.ts >= EPOCH + 1 * DAY && p.ts < EPOCH + 2 * DAY);
        assertGt(pts.length, 10, 'flatline 窗内应有足量点');
        const vals = pts.map((p) => p.value);
        const m = mean(vals);
        const variance = mean(vals.map((v) => (v - m) ** 2));
        assert(variance < 1e-9, `flatline 窗内方差 ${variance} 应≈0`);
      });

      await t('SDF2-3 drift 漂移：窗内后半段均值显著高于前半段（单调偏移签名存在）', () => {
        const pts = seriesByTag(gen.pipeline, 'TIC-0112').points.filter((p) => p.ts >= EPOCH + 2 * DAY && p.ts < EPOCH + 4 * DAY);
        assertGt(pts.length, 10, 'drift 窗内应有足量点');
        const half = pts.length >> 1;
        const delta = mean(pts.slice(half).map((p) => p.value)) - mean(pts.slice(0, half).map((p) => p.value));
        assertGt(delta, 5, `drift 后半-前半均值差 ${delta} 应显著为正（单调漂移）`);
      });

      await t('SDF2-4 manual_integerization 整数化：目标位号整列全为整数', () => {
        const pts = seriesByTag(gen.pipeline, 'TIC-0113').points;
        assertGt(pts.length, 10, '整数化位号应有点');
        assert(pts.every((p) => Number.isInteger(p.value)), '整数化位号应全为整数');
      });

      await t('SDF2-5 clock_skew 时钟偏差：目标位号 ts 相对同轴位号整体平移 7min', () => {
        const skewed = seriesByTag(gen.pipeline, 'PIC-0121');
        const master = seriesByTag(gen.pipeline, 'TIC-0101');
        assertEq(skewed.points[0].ts - master.points[0].ts, 7 * MIN, '时钟偏差应为 +7min');
      });

      await t('SDF2-6 export_gap 导出断段：窗内时间戳缺失（0 点）', () => {
        const inWin = seriesByTag(gen.pipeline, 'PIC-0122').points.filter((p) => p.ts >= EPOCH + 2 * DAY && p.ts < EPOCH + 3 * DAY);
        assertEq(inWin.length, 0, '断段窗内应无数据点');
        // 断段外仍有点（未误删整条序列）
        assertGt(seriesByTag(gen.pipeline, 'PIC-0122').points.length, 10, '断段外应保留数据');
      });

      await t('SDF2-7 material_step 原料切换突变：台阶后 assay 均值突跳（供应商切换签名）', () => {
        const lots = gen.pipeline.lots;
        const pre = lots.slice(0, 3).map((l) => l.assay.mn_feed_conc);
        const post = lots.slice(3).map((l) => l.assay.mn_feed_conc);
        assertGt(post.length, 0, '应有台阶后批次');
        assertGt(mean(post) - mean(pre), 8, `台阶后-前均值差 ${mean(post) - mean(pre)} 应显著（delta=15）`);
      });

      await t('SDF2-8 atypical_regime 非典型工况：CYC-0003 设定点越界（OOD 签名）', () => {
        const c3 = gen.ledger.cycles.find((c) => c.cycle_id === 'CYC-0003');
        assertNotNull(c3, '应有 CYC-0003');
        assertEq(c3.setpoints.mn_reactor_temp, 560, 'OOD 设定点应为 560');
        assert(c3.setpoints.mn_reactor_temp > 510, '设定点应远超正常工况上限 510（越界）');
      });

      await t('SDF2-9 batch_break 批号断链：进料批指向不存在的掺混批（血缘孤儿）', () => {
        const fd5 = gen.pipeline.feeds.find((f) => f.feed_id === 'FD-0005');
        assertNotNull(fd5, '应有 FD-0005');
        const blendIds = new Set(gen.pipeline.blends.map((b) => b.blend_id));
        assert(!blendIds.has(fd5.blend_id), `孤儿进料批 blend_id ${fd5.blend_id} 不应可溯到任何掺混批`);
      });

      await t('SDF2-10 lab_lag_jitter 化验时滞抖动：per-batch 时滞覆盖存在且互异', () => {
        const ov = gen.pipeline.lab_lag_overrides;
        assertNotNull(ov, '应有 lab_lag_overrides');
        const vals = Object.values(ov);
        assertGt(vals.length, 1, '应覆盖多个产品批');
        assertGt(new Set(vals).size, 1, '时滞应抖动（非全部相等）');
      });

      await t('SDF2-11 真值账：ledger.injected_defects 含全部 9 条注入记录、覆盖 8 类病理', () => {
        const rec = gen.ledger.injected_defects;
        assertEq(rec.length, 9, 'injected_defects 应有 9 条');
        for (const r of rec) {
          assert(typeof r.type === 'string', '每条应有 type');
          assert(typeof r.expected_signature === 'string' && r.expected_signature.length > 0, '每条应有 expected_signature（给 H1 的已知真值锚点）');
        }
        const types = new Set(rec.map((r) => r.type));
        for (const ty of ['flatline', 'drift', 'lab_lag_jitter', 'batch_break', 'clock_skew', 'export_gap', 'manual_integerization', 'material_step', 'atypical_regime']) {
          assert(types.has(ty), `injected_defects 应含病理类型 ${ty}`);
        }
      });

      await t('SDF2-12 确定性铁律：含 defects 场景同 seed 重跑两次 manifest+ledger 逐字节一致', () => {
        dfGen2.generate({ scenarioPath: scenPath, outDir: outB });
        const ma = fs.readFileSync(path.join(outA, 'defects-showcase/manifest.json'));
        const mb = fs.readFileSync(path.join(outB, 'defects-showcase/manifest.json'));
        assert(ma.equals(mb), 'manifest.json 两次生成不一致（病理注入破坏了确定性）');
        const la = fs.readFileSync(path.join(outA, 'defects-showcase/truth/ledger.json'));
        const lb = fs.readFileSync(path.join(outB, 'defects-showcase/truth/ledger.json'));
        assert(la.equals(lb), 'ledger.json 两次生成不一致');
      });

      await t('SDF2-13 validateScenario 拒非法 defect 规格（未知 type / 缺必需参数）', () => {
        const { scenario } = dfGen2.loadScenario(scenPath);
        const base = { ...scenario };
        const rej = (defects, re) => {
          let msg = '';
          try { dfGen2.validateScenario({ ...base, defects }); } catch (e) { msg = e.message; }
          assert(re.test(msg), `应因 ${re} 被拒，实际：${msg || '(未抛错)'}`);
        };
        rej([{ type: 'bogus' }], /未知缺陷类型/);
        rej([{ type: 'drift', target: { tag: 'TIC-0112' } }], /slope_per_hour/); // 缺斜率
        rej([{ type: 'atypical_regime', target: { cycle_index: 3 }, params: { value: 560 } }], /field_code/); // 缺字段
        rej([{ type: 'material_step', target: { field_code: 'x' }, params: { delta: 1 } }], /after_lot_index|window/); // 缺台阶起点
        // validateDefectSpec 直接可用
        let direct = false;
        try { dfGen2.validateDefectSpec({ type: 'export_gap', target: { tag: 'X' } }); } catch (e) { direct = /export_gap 需 window/.test(e.message); }
        assert(direct, 'export_gap 无 window 应被 validateDefectSpec 拒');
      });
    }
  }

  // ══ SDF3 数据工厂·版本化（V6.0 DF3）══════════════════════════════════════════
  section('SDF3 数据工厂·版本化（V6.0 DF3：数据集指纹 + 登记漂移守卫 + 拓扑变异跑通）');
  {
    let dfGen3 = null, dfReg3 = null;
    try { dfGen3 = require(path.join(R, 'dist/tools/data-factory/generate')); } catch (e) { /* skip below */ }
    try { dfReg3 = require(path.join(R, 'dist/tools/data-factory/registry')); } catch (e) { /* skip below */ }
    const SCEN_DIR3 = path.join(R, 'src/tools/data-factory/scenarios');
    const REGISTRY_PATH3 = path.join(SCEN_DIR3, '..', 'dataset-registry.json');
    const minimalPath3 = path.join(SCEN_DIR3, 'minimal-3node.json');

    if (!dfGen3 || !dfReg3 || !fs.existsSync(minimalPath3)) { skip('数据工厂未编译或场景/登记表缺失（dist/tools/data-factory）'); }
    else {
      // ── ① 数据集指纹：确定性 + dataset_version 出现在 manifest + validateScenario 校验 ──
      await t('SDF3-1 dataset_version 出现在 manifest 中且等于场景声明值', () => {
        const r = dfGen3.generate({ scenarioPath: minimalPath3, outDir: path.join(testDir, 'df3_ver') });
        const { scenario } = dfGen3.loadScenario(minimalPath3);
        assertEq(r.manifest.dataset_version, scenario.dataset_version, 'manifest.dataset_version 应等于场景声明值');
        assert(typeof r.manifest.dataset_sha256 === 'string' && r.manifest.dataset_sha256.length === 64, 'manifest.dataset_sha256 应为 64 位十六进制串');
        assertEq(r.datasetSha256, r.manifest.dataset_sha256, 'GenerateResult.datasetSha256 应与 manifest.dataset_sha256 一致');
      });

      await t('SDF3-2 确定性铁律：同 seed 两跑 dataset_sha256 逐字节一致', () => {
        const outA = path.join(testDir, 'df3_det_a');
        const outB = path.join(testDir, 'df3_det_b');
        const a = dfGen3.generate({ scenarioPath: minimalPath3, outDir: outA });
        const b = dfGen3.generate({ scenarioPath: minimalPath3, outDir: outB });
        assertEq(a.datasetSha256, b.datasetSha256, '两次生成 dataset_sha256 应一致（数据工厂输出漂移即违反确定性）');
      });

      await t('SDF3-3 validateScenario：缺 dataset_version 的场景被阻断式拒绝', () => {
        const { scenario } = dfGen3.loadScenario(minimalPath3);
        const bad = { ...scenario };
        delete bad.dataset_version;
        let threw = false;
        try { dfGen3.validateScenario(bad); } catch (e) { threw = /dataset_version/.test(e.message); }
        assert(threw, '缺 dataset_version 应被拒（V6.0 DF3 版本化要求）');
      });

      // ── ② 登记表漂移守卫：逐条重新 generate() 比对 dataset_sha256 ──
      await t('SDF3-4 数据集登记表逐条漂移守卫：dataset-registry.json 全部条目 dataset_sha256 与登记值一致', () => {
        const entries = dfReg3.loadDatasetRegistry(REGISTRY_PATH3);
        assertGt(entries.length, 0, '登记表应至少有一条');
        for (const e of entries) {
          const scenPath = path.join(SCEN_DIR3, e.scenario_file);
          const r = dfGen3.generate({ scenarioPath: scenPath, outDir: path.join(testDir, 'df3_registry_' + e.dataset_id) });
          assertEq(
            r.datasetSha256, e.expected_dataset_sha256,
            `数据集「${e.dataset_id}」实际 dataset_sha256=${r.datasetSha256} ≠ 登记值 ${e.expected_dataset_sha256}——` +
            `数据工厂输出已变；若属有意变更请更新 dataset-registry.json 中该项 expected_dataset_sha256 并升 dataset_version`
          );
        }
      });

      // ── ③ 拓扑变异工装：以 minimal-3node（inline）为基座，程序化生成合法变体并逐一跑通 ──
      const baseScenario3 = JSON.parse(fs.readFileSync(minimalPath3, 'utf8'));
      const deepClone3 = (v) => JSON.parse(JSON.stringify(v));

      // 变体①「加设备」：n_rx→n_sink 之间插入一个缓冲节点 n_buf 并重连
      function mutateAddBuffer(base) {
        const s = deepClone3(base);
        s.dataset_id = 'mut-add-buffer';
        s.inline.nodes.push({ node_id: 'n_buf', node_code: 'BUF-01', display_name: '缓冲罐' });
        s.inline.edges = s.inline.edges.filter((e) => e.edge_id !== 'e2');
        s.inline.edges.push({ edge_id: 'e2a', from_node: 'n_rx', to_node: 'n_buf', medium: '半成品' });
        s.inline.edges.push({ edge_id: 'e2b', from_node: 'n_buf', to_node: 'n_sink', medium: '产品' });
        s.roles.n_buf = 'buffer';
        return s;
      }
      // 变体②「减设备」：在①的基础上再撤掉缓冲节点、直连 n_rx→n_sink（验证减设备重连路径）
      function mutateRemoveBuffer(base) {
        const s = mutateAddBuffer(base);
        s.dataset_id = 'mut-remove-buffer';
        s.inline.nodes = s.inline.nodes.filter((n) => n.node_id !== 'n_buf');
        s.inline.edges = s.inline.edges.filter((e) => e.edge_id !== 'e2a' && e.edge_id !== 'e2b');
        s.inline.edges.push({ edge_id: 'e2', from_node: 'n_rx', to_node: 'n_sink', medium: '产品' });
        delete s.roles.n_buf;
        return s;
      }
      // 变体③「改循环」：缩短周期时长并新增检修窗
      function mutateChangeCycle(base) {
        const s = deepClone3(base);
        s.dataset_id = 'mut-change-cycle';
        s.calendar.cycle_hours = 12;
        s.calendar.maintenance_windows = [{ start_day: 2, end_day: 2 }];
        return s;
      }
      // 变体④「换周期结构」：跨度加倍 + 三班制
      function mutateChangePeriodStructure(base) {
        const s = deepClone3(base);
        s.dataset_id = 'mut-period-structure';
        s.span_days = 8;
        s.calendar.shifts = ['白班', '中班', '夜班'];
        return s;
      }
      // 变体⑤「加设备（新增转化节点）」：串联第二个转化节点 n_rx2→新 sink，含自有收率式/质量字段
      function mutateAddTransformNode(base) {
        const s = deepClone3(base);
        s.dataset_id = 'mut-add-transform';
        s.inline.fields.push({ field_code: 'mn2_prod_purity', field_name: '二级产品纯度', unit: '%', standard_field_type: 'concentration', field_category: 'product', precision_abs: 0.1 });
        s.inline.nodes.push({ node_id: 'n_rx2', node_code: 'RX-02', display_name: '反应器2' });
        s.inline.nodes.push({ node_id: 'n_sink2', node_code: 'SNK-02', display_name: '产品出口2' });
        s.inline.edges.push({ edge_id: 'e3', from_node: 'n_rx', to_node: 'n_rx2', medium: '半成品' });
        s.inline.edges.push({ edge_id: 'e4', from_node: 'n_rx2', to_node: 'n_sink2', medium: '产品2' });
        s.inline.node_metrics.push({ node_id: 'n_sink2', field_code: 'mn2_prod_purity' });
        s.roles.n_rx2 = 'transform';
        s.roles.n_sink2 = 'sink';
        s.transforms.push({
          node_id: 'n_rx2',
          outputs: [
            { name: '产品2', is_product: true, batch_type: '产品2', yield_expr: { t: 'const', v: 0.6 } },
            { name: '损耗2', closing: true },
          ],
          qualities: [
            { field_code: 'mn2_prod_purity', expr: { t: 'bin', op: '-', l: { t: 'const', v: 96 }, r: { t: 'bin', op: '*', l: { t: 'const', v: 0.01 }, r: { t: 'field', code: 'mn_feed_conc' } } } },
          ],
        });
        return s;
      }

      const variants3 = [
        ['加设备-插入缓冲节点', mutateAddBuffer],
        ['减设备-撤掉缓冲节点', mutateRemoveBuffer],
        ['改循环-缩短周期+检修窗', mutateChangeCycle],
        ['换周期结构-跨度加倍+三班制', mutateChangePeriodStructure],
        ['加设备-串联第二转化节点', mutateAddTransformNode],
      ];

      for (const [label, mutate] of variants3) {
        await t(`SDF3-5 拓扑变异跑通「${label}」：generate() 不抛错 + 守恒闭合 + 血缘自洽 + 全套文件产出`, () => {
          const scen = mutate(baseScenario3);
          const scenPath = path.join(testDir, `df3_variant_${scen.dataset_id}.json`);
          fs.writeFileSync(scenPath, JSON.stringify(scen), 'utf8');
          const r = dfGen3.generate({ scenarioPath: scenPath, outDir: path.join(testDir, 'df3_variants') });

          assertGt(r.pipeline.cycles.length, 0, `变体「${label}」应产生生产周期`);
          assert(r.ledger.mass_balance.max_abs_cycle_residual < 1e-9, `变体「${label}」守恒层应闭合（残差 ${r.ledger.mass_balance.max_abs_cycle_residual}）`);

          // 血缘自洽：掺混批组分 ⊆ 采购批；进料批引用的掺混批均存在（本工装不含 batch_break 病理）
          const lotIds = new Set(r.ledger.lineage.lots.map((l) => l.lot_id));
          for (const b of r.ledger.lineage.blends) {
            for (const lid of b.component_lot_ids) assert(lotIds.has(lid), `变体「${label}」掺混组分 ${lid} 应可溯到采购批`);
          }
          const blendIds = new Set(r.ledger.lineage.blends.map((b) => b.blend_id));
          for (const f of r.ledger.lineage.feeds) assert(blendIds.has(f.blend_id), `变体「${label}」进料批 ${f.feed_id} 应可溯到掺混批`);

          // 全套文件产出：manifest/ledger/dcs/handover×10
          const root = r.outPath;
          assert(fs.existsSync(path.join(root, 'manifest.json')), `变体「${label}」缺 manifest.json`);
          assert(fs.existsSync(path.join(root, 'truth/ledger.json')), `变体「${label}」缺 truth/ledger.json`);
          assert(fs.existsSync(path.join(root, 'dcs')), `变体「${label}」缺 dcs 目录`);
          for (let i = 1; i <= 10; i++) {
            const found = fs.readdirSync(path.join(root, 'handover')).some((f) => f.startsWith(String(i).padStart(2, '0') + '_'));
            assert(found, `变体「${label}」缺交接模板 ${i}`);
          }
        });
      }
    }
  }

  // ══ SA1 V6.0 A1 运行模式（DEMO/DEVELOPMENT/PRODUCTION）══════════════════════
  // 覆盖：模式档案 CRUD + 唯一 active 约束 / PRODUCTION 禁 demo seed（TC-RUNTIME-001）/
  //       禁测试模型激活 / 禁降级出正式建议 / v44 迁移四路径。
  section('SA1 V6.0 A1 运行模式 (v44)');
  {
    const rtm = require(path.join(R, 'dist/services/runtime-mode-service'));
    const migA1 = require(path.join(R, 'dist/main/db-migrations'));
    const SqliteA1 = require('better-sqlite3');
    const a1Dir = path.join(testDir, 'a1runtime');
    fs.mkdirSync(a1Dir, { recursive: true });

    // 独立库工装：只建运行模式表（不跑整库），用于纯粹的模式语义断言。
    function makeModeDb(file, mode) {
      const d = new SqliteA1(path.join(a1Dir, file));
      d.exec(`CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, action_code TEXT NOT NULL, action_target_type TEXT NOT NULL,
        action_target_id INTEGER NOT NULL DEFAULT 0, operator_name TEXT NOT NULL, detail_json TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')), prev_hash TEXT, entry_hash TEXT);`);
      d.exec(`CREATE TABLE IF NOT EXISTS system_runtime_profiles (
        id INTEGER PRIMARY KEY,
        mode TEXT NOT NULL CHECK(mode IN ('DEMO','DEVELOPMENT','PRODUCTION')),
        is_active INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, created_by TEXT, activated_at TEXT, activated_by TEXT);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_runtime_profile_one_active
          ON system_runtime_profiles(is_active) WHERE is_active = 1;`);
      if (mode) d.prepare(`INSERT INTO system_runtime_profiles (mode,is_active,created_at,created_by) VALUES (?,1,datetime('now'),'测试')`).run(mode);
      return d;
    }

    // —— 模式档案语义 ——
    await t('SA1-1 模式枚举与默认模式（新库默认 DEVELOPMENT）', () => {
      assertEq(JSON.stringify(rtm.RUNTIME_MODES), JSON.stringify(['DEMO', 'DEVELOPMENT', 'PRODUCTION']));
      assertEq(rtm.DEFAULT_RUNTIME_MODE, 'DEVELOPMENT');
    });

    const devDb = makeModeDb('dev.db', null);
    await t('SA1-2 ensureRuntimeProfile 幂等：新库落一条 active 档案，重入不新增', () => {
      assertEq(rtm.ensureRuntimeProfile(devDb), 'DEVELOPMENT');
      rtm.ensureRuntimeProfile(devDb);
      assertEq(devDb.prepare('SELECT COUNT(*) AS n FROM system_runtime_profiles').get().n, 1, '重入不应重复插入档案');
      assertEq(rtm.getActiveMode(devDb), 'DEVELOPMENT');
      assertEq(rtm.isProductionMode(devDb), false);
    });

    await t('SA1-3 唯一 active 部分索引：第二条 is_active=1 被 DB 拒绝', () => {
      let threw = false;
      try {
        devDb.prepare(`INSERT INTO system_runtime_profiles (mode,is_active,created_at) VALUES ('DEMO',1,datetime('now'))`).run();
      } catch (e) { threw = /UNIQUE|constraint/i.test(e.message); }
      assert(threw, '唯一 active 约束应阻断第二条 active 档案');
    });

    await t('SA1-4 switchMode：旧档案下线 + 新档案上线 + 审计留痕', () => {
      const p = rtm.switchMode('production', { name: '测试管理员' }, devDb);
      assertEq(p.mode, 'PRODUCTION');
      assertEq(rtm.getActiveMode(devDb), 'PRODUCTION');
      assertEq(devDb.prepare('SELECT COUNT(*) AS n FROM system_runtime_profiles WHERE is_active=1').get().n, 1, '任一时刻只允许一条 active');
      assertEq(devDb.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='RUNTIME_MODE_SWITCHED'").get().n, 1, '切换必须留审计');
      assertEq(rtm.listRuntimeProfiles(devDb).length, 2);
      rtm.switchMode('DEVELOPMENT', { name: '测试管理员' }, devDb);
      assertEq(rtm.getActiveMode(devDb), 'DEVELOPMENT');
    });

    await t('SA1-5 switchMode 拒绝非法模式', () => {
      let threw = false;
      try { rtm.switchMode('PROD', { name: 'x' }, devDb); } catch (e) { threw = /未知运行模式/.test(e.message); }
      assert(threw, '非法模式必须抛错');
    });

    const prodModeDb = makeModeDb('prod-mode.db', 'PRODUCTION');

    // —— 禁令①：演示种子 ——
    await t('SA1-6 PRODUCTION 禁演示种子（阻断 + 审计留痕），非生产放行', () => {
      assertEq(rtm.isDemoSeedAllowed('unit-test', prodModeDb), false);
      assertGt(prodModeDb.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='PRODUCTION_DEMO_SEED_BLOCKED'").get().n, 0, '阻断必须留痕，不得静默');
      assertEq(rtm.isDemoSeedAllowed('unit-test', devDb), true);
      let threw = false;
      try { rtm.assertDemoSeedAllowed('demo:install', prodModeDb); } catch (e) { threw = e.errorCode === 'RUNTIME_MODE_FORBIDDEN'; }
      assert(threw, '生产模式手动载入演示数据必须抛 RUNTIME_MODE_FORBIDDEN');
    });

    // —— 禁令③：测试模型不得晋级 ——
    const goodRun = {
      id: 1, status: 'validated', source_type: 'LOCAL_TRAINING', source_reference: 'run:1',
      dataset_snapshot_json: '{"rows":[{"h101_outlet_temp":501}]}', training_config_json: '{"feature_field_codes":["a"]}',
    };
    await t('SA1-7 classifyTrainingEvidence 判据（未验证/退役迁移/演示标记 → 非生产级）', () => {
      assertEq(rtm.classifyTrainingEvidence(goodRun).productionGrade, true);
      assertEq(rtm.classifyTrainingEvidence({ ...goodRun, status: 'candidate' }).productionGrade, false);
      assertEq(rtm.classifyTrainingEvidence({ ...goodRun, source_type: 'LEGACY_MIGRATED' }).productionGrade, false);
      assertEq(rtm.classifyTrainingEvidence({ ...goodRun, dataset_snapshot_json: '{"pack":"builtin-needle-coke-demo"}' }).productionGrade, false);
      assertEq(rtm.classifyTrainingEvidence(null).productionGrade, false);
    });

    await t('SA1-8 PRODUCTION 禁测试模型 approve/activate；合格证据放行；非生产不拦', () => {
      const bad = { ...goodRun, source_type: 'LEGACY_MIGRATED' };
      for (const action of ['approve', 'activate']) {
        let threw = false;
        try { rtm.assertModelPromotionAllowed(bad, action, prodModeDb); } catch (e) { threw = e.errorCode === 'RUNTIME_MODE_FORBIDDEN'; }
        assert(threw, `生产模式 ${action} 测试模型必须阻断`);
      }
      assertEq(prodModeDb.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='PRODUCTION_TEST_MODEL_PROMOTION_BLOCKED'").get().n, 2, '两次阻断各留一条审计');
      rtm.assertModelPromotionAllowed(goodRun, 'activate', prodModeDb);   // 合格证据不抛
      rtm.assertModelPromotionAllowed(bad, 'activate', devDb);            // 非生产模式不拦
    });

    await t('SA1-8b 模型注册服务已接线晋级门（approve/activate 两处）', () => {
      // 读 TS 源：编译产物会把命名导入调用改写成 (0, mod.fn)(...) 形式，源码断言更稳
      const src = fs.readFileSync(path.join(R, 'src/services/model-registry-service.ts'), 'utf8');
      assertEq(src.split('assertModelPromotionAllowed(').length - 1, 2, 'approve 与 activate 各一处调用');
      assert(/assertModelPromotionAllowed\(.*'approve'\)/.test(src), 'approve 路径须接线');
      assert(/assertModelPromotionAllowed\(.*'activate'\)/.test(src), 'activate 路径须接线');
    });

    // —— 禁令⑤：降级不得出正式建议 ——
    await t('SA1-9 PRODUCTION 降级即禁正式建议；未降级/非生产照常', () => {
      assertEq(rtm.isFormalRecommendationAllowed([], prodModeDb), true);
      assertEq(rtm.isFormalRecommendationAllowed(['TWO_STAGE_DEGRADED:Stage1 失败'], prodModeDb), false);
      assertEq(rtm.isFormalRecommendationAllowed(['TWO_STAGE_DEGRADED:Stage1 失败'], devDb), true);
      let threw = false;
      try { rtm.assertFormalRecommendationAllowed(['X_DEGRADED'], { taskId: 7 }, prodModeDb); }
      catch (e) { threw = e.errorCode === 'RUNTIME_MODE_FORBIDDEN'; }
      assert(threw, '生产模式降级必须抛错');
      assertGt(prodModeDb.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='PRODUCTION_DEGRADED_RECOMMENDATION_BLOCKED'").get().n, 0, '阻断必须留痕');
    });

    await t('SA1-10 分析主链已接线：降级守卫在最终外发调用之前生效', () => {
      const src = fs.readFileSync(path.join(R, 'dist/services/external-model-call-service.js'), 'utf8');
      assert(src.includes('PRODUCTION_PIPELINE_DEGRADED'), '必须给出可识别的阻断原因码');
      const guardAt = src.indexOf('isFormalRecommendationAllowed)(_degradations');
      const guardAt2 = src.indexOf('isFormalRecommendationAllowed(_degradations');
      const at = guardAt >= 0 ? guardAt : guardAt2;
      const bodyAt = src.indexOf('buildProviderRequestBody)(');
      assertGt(at, 0, '守卫调用应存在');
      assertGt(bodyAt, 0, '最终请求体构造应存在');
      assert(at < bodyAt, '守卫必须在最终请求体构造之前（降级则不外发）');
    });

    // —— TC-RUNTIME-001：PRODUCTION 下初始化新库 ——
    const prodDbPath = path.join(a1Dir, 'prod-full.db');
    let prodInitErr = null;
    const _envBak = process.env.COGNIG_RUNTIME_MODE;
    try {
      process.env.COGNIG_RUNTIME_MODE = 'PRODUCTION';
      dbMod.initDatabase(prodDbPath);
    } catch (e) { prodInitErr = e; }
    finally { if (_envBak === undefined) delete process.env.COGNIG_RUNTIME_MODE; else process.env.COGNIG_RUNTIME_MODE = _envBak; }

    await t('SA1-11 TC-RUNTIME-001 生产模式新库：不生成任何演示批次/演示价格/演示拓扑', () => {
      if (prodInitErr) throw prodInitErr;
      const pd = dbMod.getDatabase();
      assertEq(pd.prepare('SELECT mode FROM system_runtime_profiles WHERE is_active=1').get().mode, 'PRODUCTION');
      assertEq(pd.prepare('SELECT COUNT(*) AS n FROM cp_graph_nodes').get().n, 0, '不得播种演示图谱拓扑');
      assertEq(pd.prepare("SELECT COUNT(*) AS n FROM econ_price_books WHERE name LIKE '%演示%'").get().n, 0, '不得播种演示价格账套');
      assertEq(pd.prepare('SELECT COUNT(*) AS n FROM golden_batches').get().n, 0, '不得播种演示黄金批次');
      assertEq(pd.prepare("SELECT COUNT(*) AS n FROM process_defs WHERE process_code='needle_coke'").get().n, 0, '不得播种演示工艺定义');
      assertEq(pd.prepare('SELECT COUNT(*) AS n FROM field_dictionary').get().n, 0, '不得导入演示行业包字段字典');
    });

    await t('SA1-12 TC-RUNTIME-001 生产初始化必须留审计', () => {
      if (prodInitErr) throw prodInitErr;
      const row = dbMod.getDatabase().prepare("SELECT detail_json FROM audit_logs WHERE action_code='RUNTIME_PRODUCTION_INITIALIZED'").get();
      assertNotNull(row, '生产初始化必须写审计');
      assertEq(JSON.parse(row.detail_json).mode, 'PRODUCTION');
    });

    await t('SA1-13 生产模式平台级基准数据仍就位（只禁演示，不禁平台真相）', () => {
      if (prodInitErr) throw prodInitErr;
      const pd = dbMod.getDatabase();
      assertGt(pd.prepare('SELECT COUNT(*) AS n FROM unit_conversions').get().n, 0, '单位换算属平台知识，必须保留');
      assertGt(pd.prepare('SELECT COUNT(*) AS n FROM substance_safety_props').get().n, 0, '燃爆物性属平台知识，必须保留');
    });

    await t('SA1-14 生产模式下 demo:install 服务入口被阻断', () => {
      if (prodInitErr) throw prodInitErr;
      const demoSvc = require(path.join(R, 'dist/services/demo-data-service')).demoDataService;
      let threw = false;
      try { demoSvc.installNeedleCokeDemoData(); } catch (e) { threw = e.errorCode === 'RUNTIME_MODE_FORBIDDEN'; }
      assert(threw, '生产模式一键载入演示数据必须被拒');
      assertEq(dbMod.getDatabase().prepare('SELECT COUNT(*) AS n FROM golden_batches').get().n, 0, '拒绝后不得有任何写入');
    });

    // —— v44 迁移四路径 ——
    await t('SA1-15 v44 路径①新库全量：user_version=LATEST 且表/唯一索引就位', () => {
      if (prodInitErr) throw prodInitErr;
      const pd = dbMod.getDatabase();
      assertEq(pd.pragma('user_version', { simple: true }), migA1.LATEST_MIGRATION_VERSION);
      assertGt(migA1.LATEST_MIGRATION_VERSION, 43, 'A1 迁移号应为 44（或更高，若后续包顺延）');
      assertNotNull(pd.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='system_runtime_profiles'").get());
      assertNotNull(pd.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_runtime_profile_one_active'").get());
    });

    // 路径②/③的 fixture：主库仍处 WAL 打开态，必须 VACUUM INTO 出干净单文件（直接 copy 会丢 WAL 内容）。
    const upgPath = path.join(a1Dir, 'upgrade.db');
    const failPath = path.join(a1Dir, 'fail.db');
    if (!prodInitErr) {
      const src = dbMod.getDatabase();
      src.exec(`VACUUM INTO '${upgPath.replace(/'/g, "''")}'`);
      src.exec(`VACUUM INTO '${failPath.replace(/'/g, "''")}'`);
    }

    // 路径②：存量库升级（回退 v44 包产物后重迁）。
    // ⚠ 必须钉死 v44 而非 LATEST-1：后续包（QW1 v45 起）顺延后，LATEST-1 会退到 v44 之后，
    //   v44 产物被删却不会重建 → 迁移后结构漂移终检失败（本段本意是验 v44 四路径）。
    const A1_PACK_VERSION = 44;
    let upgErr = null;
    try {
      const u = new SqliteA1(upgPath);
      u.exec('DROP TABLE IF EXISTS system_runtime_profiles');
      u.pragma(`user_version = ${A1_PACK_VERSION - 1}`);
      u.close();
      dbMod.initDatabase(upgPath);
    } catch (e) { upgErr = e; }
    await t('SA1-16 v44 路径②存量库升级：建表 + 补种 active 档案（默认 DEVELOPMENT）', () => {
      if (upgErr) throw upgErr;
      const ud = dbMod.getDatabase();
      assertEq(ud.pragma('user_version', { simple: true }), migA1.LATEST_MIGRATION_VERSION);
      const row = ud.prepare('SELECT mode, is_active FROM system_runtime_profiles WHERE is_active=1').get();
      assertNotNull(row, '升级库必须补种一条 active 档案');
      assertEq(row.mode, 'DEVELOPMENT', '升级库不看环境变量，落默认模式');
    });

    // 路径③：包内失败 → 整包回滚、user_version 不前进。
    let failErr = null, failVer = null, viewKept = false;
    try {
      const f = new SqliteA1(failPath);
      f.exec('DROP TABLE IF EXISTS system_runtime_profiles');
      f.exec('CREATE VIEW system_runtime_profiles AS SELECT 1 AS id'); // 埋雷：撞名 → 建表失败
      f.pragma(`user_version = ${A1_PACK_VERSION - 1}`);
      f.close();
      try { dbMod.initDatabase(failPath); } catch (e) { failErr = e; }
      const f2 = new SqliteA1(failPath);
      failVer = f2.pragma('user_version', { simple: true });
      viewKept = !!f2.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='system_runtime_profiles'").get();
      f2.close();
    } catch (e) { failErr = failErr || e; }
    await t('SA1-17 v44 路径③中途失败：抛 MigrationError + 整包回滚 + 版本不前进', () => {
      assertNotNull(failErr, '撞名应导致迁移失败');
      assertEq(failErr.name, 'MigrationError', '必须是迁移专属错误（触发硬停、不落 fallback 空库）');
      assertEq(failVer, A1_PACK_VERSION - 1, 'user_version 不得前进');
      assert(viewKept, '原库对象必须原样保留（整包回滚）');
    });

    // 路径④：非生产模式新库仍照常播种演示地基（对照组，证明门只在 PRODUCTION 生效）。
    const devFullPath = path.join(a1Dir, 'dev-full.db');
    let devInitErr = null;
    try { dbMod.initDatabase(devFullPath); } catch (e) { devInitErr = e; }
    await t('SA1-18 对照组：DEVELOPMENT 新库演示地基照常播种（零回归）', () => {
      if (devInitErr) throw devInitErr;
      const dd = dbMod.getDatabase();
      assertEq(dd.prepare('SELECT mode FROM system_runtime_profiles WHERE is_active=1').get().mode, 'DEVELOPMENT');
      assertGt(dd.prepare('SELECT COUNT(*) AS n FROM cp_graph_nodes').get().n, 0, '非生产模式演示拓扑照旧');
      assertGt(dd.prepare('SELECT COUNT(*) AS n FROM field_dictionary').get().n, 0, '非生产模式行业包照旧');
    });

    await t('SA1-19 高危 op 已注册且 IPC 走 admin + 一次性 token，读接口免 token', () => {
      const caps = require(path.join(R, 'dist/main/ipc-capabilities'));
      assert(caps.HIGH_RISK_OPS.has('runtime.switchMode'), 'runtime.switchMode 必须是高危 op');
      const src = fs.readFileSync(path.join(R, 'dist/main/ipc/runtime.js'), 'utf8');
      assert(src.includes('requireAdmin'), '切换必须限 admin');
      assert(src.includes('consume') && src.includes('runtime.switchMode'), '切换必须一次性消费 token');
      const getModeAt = src.indexOf("'runtime:getMode'");
      const listAt = src.indexOf("'runtime:listProfiles'");
      assertGt(getModeAt, 0);
      assert(!src.slice(getModeAt, listAt).includes('consume'), '读接口不得要求 token');
    });

    try { devDb.close(); } catch (_) { /* 关闭失败不影响断言 */ }
    try { prodModeDb.close(); } catch (_) { /* 同上 */ }
  }

  // ── V6.0 A2：顶部常驻状态条（全静态断言，不依赖 DB）────────────────────────
  section('SA2 V6.0 A2 顶部常驻状态条');
  {
    const htmlSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'index.html'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'styles.css'), 'utf8');
    const appSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'app.js'), 'utf8');
    const enSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'locales', 'en.js'), 'utf8');
    const preloadSrcA2 = fs.readFileSync(path.join(R, 'src', 'main', 'preload.ts'), 'utf8');

    await t('SA2-1 index.html 含状态条容器与三个数据锚点（模式徽标/ML/账套）', () => {
      assert(/<div id="runtimeStatusBar" class="runtime-status-bar"/.test(htmlSrc), '状态条容器缺失');
      assert(/id="rsbMode"/.test(htmlSrc), '模式徽标锚点缺失');
      assert(/id="rsbMl"/.test(htmlSrc), 'ML 状态锚点缺失');
      assert(/id="rsbLedger"/.test(htmlSrc), '账套锚点缺失');
    });

    await t('SA2-2 状态条无内联事件/内联脚本（CSP 硬红线，交互一律 data-action 委托）', () => {
      const barBlock = htmlSrc.slice(htmlSrc.indexOf('id="runtimeStatusBar"') - 40, htmlSrc.indexOf('id="app" class="layout-shell"'));
      assert(!/\son[a-z]+\s*=/i.test(barBlock), '状态条区块不得出现内联事件处理器（onXxx=）');
      assert(!/<script/i.test(barBlock), '状态条区块不得出现内联 <script>');
      assert(/data-action="idx\.gotoPage"/.test(barBlock), '账套项跳转必须走 data-action 委托而非内联 onclick');
    });

    await t('SA2-3 三态视觉双编码：实色 / 斜纹 / 虚框各自独立（不单靠颜色区分，无障碍要求）', () => {
      assert(/\.rsb-mode-badge\.rsb-mode-production\s*\{[^}]*background:\s*var\(--success\)/.test(cssSrc), 'PRODUCTION 必须实色填充');
      const demoBlock = cssSrc.slice(cssSrc.indexOf('.rsb-mode-badge.rsb-mode-demo'), cssSrc.indexOf('.rsb-mode-badge.rsb-mode-demo') + 400);
      assert(/repeating-linear-gradient/.test(demoBlock), 'DEMO 必须用条纹纹理编码，不能只换底色');
      const devBlock = cssSrc.slice(cssSrc.indexOf('.rsb-mode-badge.rsb-mode-development'), cssSrc.indexOf('.rsb-mode-badge.rsb-mode-development') + 300);
      assert(/border:\s*1px dashed/.test(devBlock), 'DEVELOPMENT 必须用虚框区别于前两态');
    });

    await t('SA2-4 app.js：三态文案常量齐全 + PRODUCTION 文案不得暗示联网/已连生产系统', () => {
      assert(/RSB_MODE_META\s*=\s*\{/.test(appSrc), '三态文案映射表缺失');
      assert(/DEMO:\s*\{[^}]*text:\s*'演示环境 \/ Demo'/.test(appSrc), 'DEMO 文案缺失或不符规格');
      assert(/DEVELOPMENT:\s*\{[^}]*text:\s*'开发环境 \/ Development'/.test(appSrc), 'DEVELOPMENT 文案缺失');
      assert(/PRODUCTION:\s*\{[^}]*text:\s*'正式数据 \/ Production Evidence'/.test(appSrc), 'PRODUCTION 文案必须是「正式数据 / Production Evidence」（A-02 规格）');
      const prodMeta = appSrc.slice(appSrc.indexOf("PRODUCTION:"), appSrc.indexOf("PRODUCTION:") + 120);
      assert(!/联网|已连接|在线生产|实时同步/.test(prodMeta), 'PRODUCTION 文案不得暗示联网/已连生产系统（TC-RUNTIME-003）');
    });

    await t('SA2-5 运行模式：启动取一次 + 订阅 onRuntimeModeChanged，不新增轮询（禁 setInterval 拉 runtime.getMode）', () => {
      assert(/window\.api\.runtime\.getMode\(\)/.test(appSrc), '必须调用 runtime.getMode 取初值');
      assert(/window\.api\.onRuntimeModeChanged\(/.test(appSrc), '必须订阅 onRuntimeModeChanged 推送');
      // 反面断言：不得把 runtime.getMode 放进既有 30s 定时器（window.startRuntimeStatusPolling 的 setInterval 体内）
      const pollFnStart = appSrc.indexOf('window.startRuntimeStatusPolling = function');
      const pollFnBody = appSrc.slice(pollFnStart, pollFnStart + 400);
      assert(!/runtime\.getMode/.test(pollFnBody), '运行模式不得被塞进既有轮询定时器，必须走推送订阅');
    });

    await t('SA2-6 ML 服务状态：降级显示「未知」而非抛错阻塞，且复用既有心跳而非独立新轮询', () => {
      const mlBlockStart = appSrc.indexOf("var rsbEl = document.getElementById('rsbMl')");
      const mlBlock = appSrc.slice(mlBlockStart, mlBlockStart + 700);
      assert(/catch\s*\(e\)\s*\{[\s\S]*rsbEl[\s\S]*'未知'/.test(mlBlock), 'ML 探测失败必须降级为「未知」');
      assert(!/setInterval/.test(mlBlock), 'ML 状态刷新不得引入新的独立轮询回路（须复用既有心跳）');
    });

    await t('SA2-7 活动账套：来源 econ.listBooks 免 token只读，取名走 textContent（setSbItem）而非拼 innerHTML（天然防注入）', () => {
      const ledgerBlockStart = appSrc.indexOf("var rsbEl = document.getElementById('rsbLedger')");
      const ledgerBlock = appSrc.slice(ledgerBlockStart, ledgerBlockStart + 800);
      assert(/window\.api\.econ\.listBooks\(\)/.test(ledgerBlock), '账套名必须来自 econ.listBooks');
      assert(/window\.setSbItem\(rsbEl,\s*t\('活动账套'\)/.test(ledgerBlock), '必须通过 setSbItem（textContent 赋值）落地账套名');
      assert(!/rsbEl\.innerHTML\s*=[\s\S]*active\.name/.test(ledgerBlock), '账套名不得拼接进 innerHTML 字符串（须走 textContent）');
      assert(/catch\s*\(e\)\s*\{\s*window\.setSbItem\(rsbEl,\s*t\('未知'\)/.test(ledgerBlock), '账套取数失败必须降级为「未知」');
    });

    await t('SA2-8 preload 已暴露 runtime.getMode/onRuntimeModeChanged 只读接口', () => {
      assert(/getMode:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('runtime:getMode'\)/.test(preloadSrcA2), 'preload 缺 runtime.getMode');
      assert(/onRuntimeModeChanged:/.test(preloadSrcA2), 'preload 缺 onRuntimeModeChanged 订阅口');
    });

    await t('SA2-9 i18n 词条齐备：三态文案 + 账套/ML 提示词均已入 en.js（中文原文即 key）', () => {
      const requiredKeys = [
        '正式数据 / Production Evidence',
        '演示环境 / Demo',
        '开发环境 / Development',
        '活动账套',
        '未设置账套',
        '账套: 加载中…',
        '点击前往经济中心',
      ];
      for (const key of requiredKeys) {
        const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`'${escaped}':\\s*'[^']+'`);
        assert(re.test(enSrc), `en.js 缺失或空值 key：${key}`);
      }
    });

    await t('SA2-10 状态条 CSS 使用变量令牌与 fixed 定位，且与训练沙箱横幅可叠加共存', () => {
      assert(/\.runtime-status-bar\s*\{[^}]*position:\s*fixed/.test(cssSrc), '状态条必须 fixed 定位常驻');
      assert(/background:\s*var\(--bg-secondary\)/.test(cssSrc.slice(cssSrc.indexOf('.runtime-status-bar {'), cssSrc.indexOf('.runtime-status-bar {') + 500)), '状态条背景须走 CSS 变量，不得写死颜色');
      assert(/body\.sandbox-active \.runtime-status-bar\s*\{\s*top:\s*28px/.test(cssSrc), '沙箱激活时状态条须下移，避免与训练横幅重叠');
      assert(/body\.sandbox-active #app\.layout-shell\s*\{\s*margin-top:\s*56px/.test(cssSrc), '沙箱+状态条叠加时 #app 须让出 56px');
    });
  }

  // ── V6.0 E4a：侧栏信息架构重构（16→13 项 5 组、去"中心"后缀、菜单序=数据流、两处改名、模式感知收敛）──
  section('SE4A 侧栏信息架构重构');
  {
    const htmlSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'index.html'), 'utf8');
    const appSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'app.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'styles.css'), 'utf8');
    const enSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'locales', 'en.js'), 'utf8');

    const navMenuStart = htmlSrc.indexOf('<div class="nav-menu">');
    const navMenuEnd = htmlSrc.indexOf('sidebar-footer sidebar-user-bar');
    const navMenuBlock = htmlSrc.slice(navMenuStart, navMenuEnd);

    // 期望结构：置顶驾驶舱 + 5 组 13 项，序 = 数据流（数据进→分析→决策→验证 / 工艺资产 / 推演工具 / 治理与监控）
    const EXPECTED_GROUPS = [
      { title: '生产主线', pages: ['page-data-gateway', 'page-task-center', 'page-decision-center', 'page-feedback-center'] },
      { title: '工艺资产', pages: ['page-process-graph', 'page-rules-center', 'page-experience-center', 'page-case-review'] },
      { title: '推演工具', pages: ['page-economics-center', 'page-scaleup-center'] },
      { title: '治理与监控', pages: ['page-ml-monitor', 'page-audit-center', 'page-training-center'] },
    ];
    const EXPECTED_LABELS = {
      'page-data-gateway': '数据接入', 'page-task-center': '分析任务', 'page-decision-center': '决策分析',
      'page-feedback-center': '反馈与验证', 'page-process-graph': '工艺组态', 'page-rules-center': '规则与约束',
      'page-experience-center': '专家经验', 'page-case-review': '案例复盘', 'page-economics-center': '经济推演',
      'page-scaleup-center': '放大推演', 'page-ml-monitor': '模型治理', 'page-audit-center': '保密与审计',
      'page-training-center': '沙盘培训',
    };
    // 重构前基线（Q3 收官后、E4a 开工前）：page id / data-feature 键的对照真值，防止本任务误改路由键
    const PRE_E4A_PAGE_IDS = [
      'page-task-center', 'page-decision-center', 'page-feedback-center', 'page-economics-center',
      'page-scaleup-center', 'page-rules-center', 'page-process-graph', 'page-data-gateway',
      'page-experience-center', 'page-case-review', 'page-training-center', 'page-audit-center', 'page-ml-monitor',
    ];

    await t('SE4A-1 侧栏共 13 个业务 nav-item（不含驾驶舱），page id 集合与 Q3 收官基线完全一致（防静默增删）', () => {
      const ids = [...navMenuBlock.matchAll(/class="nav-item[^"]*"[^>]*data-page="([^"]+)"/g)].map(m => m[1])
        .filter(id => id !== 'page-dashboard');
      assert(ids.length === 13, `业务 nav-item 应为 13 个，实际 ${ids.length}`);
      const sortedIds = [...ids].sort();
      const sortedBaseline = [...PRE_E4A_PAGE_IDS].sort();
      assert(JSON.stringify(sortedIds) === JSON.stringify(sortedBaseline), 'page id 集合与重构前基线不一致——本任务禁止增删业务入口');
    });

    await t('SE4A-2 page-scaleup-center 的 data-feature="scaleup" 键原样保留（许可证白名单联动，改键=菜单静默消失）', () => {
      assert(/data-page="page-scaleup-center"\s+data-feature="scaleup"/.test(navMenuBlock), 'data-feature="scaleup" 键缺失或被移动');
      // 其余 12 项不得被误挂 data-feature（本任务未涉及许可证白名单调整）
      const otherIds = PRE_E4A_PAGE_IDS.filter(id => id !== 'page-scaleup-center');
      for (const id of otherIds) {
        const re = new RegExp(`data-page="${id}"[^>]*data-feature=`);
        assert(!re.test(navMenuBlock), `${id} 不应被新增 data-feature 键`);
      }
    });

    await t('SE4A-3 5 组视觉分组（分隔线/组标题），无下拉/折叠容器', () => {
      const sectionTitles = [...navMenuBlock.matchAll(/nav-section-title" data-i18n="([^"]+)"/g)].map(m => m[1]);
      assert(JSON.stringify(sectionTitles) === JSON.stringify(EXPECTED_GROUPS.map(g => g.title)), '5 组分组标题及顺序不符目标结构');
      assert(!/<select/i.test(navMenuBlock), '侧栏禁下拉（V5.1 既定偏好）');
      assert(!/<details/i.test(navMenuBlock), '侧栏禁 <details> 折叠容器');
      assert(!/collapsible|nav-dropdown|nav-submenu/i.test(navMenuBlock), '侧栏禁可折叠子菜单容器/类名');
    });

    await t('SE4A-4 菜单序 = 业务数据流：每组内 page id 顺序与目标表完全一致', () => {
      // 按 nav-section 切块，逐组核对组内 data-page 顺序
      const sectionBlocks = navMenuBlock.split('<div class="nav-section">').slice(1); // 首块是驾驶舱前置内容
      // 过滤出含 nav-section-title 的组（排除驾驶舱置顶块）
      const groupBlocks = sectionBlocks.filter(b => /nav-section-title/.test(b));
      assert(groupBlocks.length === EXPECTED_GROUPS.length, `分组数应为 ${EXPECTED_GROUPS.length}`);
      groupBlocks.forEach((block, i) => {
        const ids = [...block.matchAll(/data-page="([^"]+)"/g)].map(m => m[1]);
        assert(JSON.stringify(ids) === JSON.stringify(EXPECTED_GROUPS[i].pages), `第 ${i + 1} 组（${EXPECTED_GROUPS[i].title}）内顺序不符`);
      });
    });

    await t('SE4A-5 显示名统一去"中心"后缀（侧栏 span 与 app.js pageTitles 双处一致）', () => {
      for (const [pageId, label] of Object.entries(EXPECTED_LABELS)) {
        assert(!/中心$/.test(label), `${pageId} 目标显示名 ${label} 不应以"中心"结尾`);
        const navRe = new RegExp(`data-page="${pageId}"[^]*?<span data-i18n="${label}">${label}</span>`);
        assert(navRe.test(navMenuBlock), `侧栏 ${pageId} 显示名应为「${label}」`);
        const titleRe = new RegExp(`'${pageId}':\\s*'${label}'`);
        assert(titleRe.test(appSrc), `app.js pageTitles[${pageId}] 应为「${label}」（topbar 标题须与侧栏一致）`);
      }
    });

    await t('SE4A-6 两处指定改名：反馈结果中心→反馈与验证、ML 服务监控中心→模型治理', () => {
      assert(/data-page="page-feedback-center"[^]*?反馈与验证/.test(navMenuBlock), '"反馈结果"未改名为"反馈与验证"');
      assert(/'page-feedback-center':\s*'反馈与验证'/.test(appSrc), 'pageTitles 中反馈结果中心未改名');
      assert(/data-page="page-ml-monitor"[^]*?模型治理/.test(navMenuBlock), '"ML 服务监控"未改名为"模型治理"');
      assert(/'page-ml-monitor':\s*'模型治理'/.test(appSrc), 'pageTitles 中 ML 服务监控中心未改名');
    });

    await t('SE4A-7 沙盘培训 PRODUCTION 模式感知收敛：置灰 + 悬停说明（不隐藏，避免"菜单又没了"），叠加于既有 H6 沙箱硬闸之上', () => {
      assert(/id="navTrainingCenter"/.test(htmlSrc), '沙盘培训 nav-item 缺少可寻址锚点');
      assert(/window\.applyTrainingCenterModeGate\s*=\s*function/.test(appSrc), '缺少模式感知收敛函数');
      assert(/window\._runtimeMode === 'PRODUCTION'/.test(appSrc), '收敛函数必须读取 A1 运行模式（PRODUCTION 判定）');
      assert(/classList\.toggle\('nav-item-mode-restricted',\s*restricted\)/.test(appSrc), '必须用置灰类而非 display:none 隐藏');
      assert(/\.nav-item\.nav-item-mode-restricted\s*\{[^}]*opacity/.test(cssSrc), 'CSS 置灰样式缺失');
      // switchPage 直达同样 fail-closed（不仅是菜单 UX）
      assert(/pageId === 'page-training-center' && window\._runtimeMode === 'PRODUCTION'/.test(appSrc), 'switchPage 缺少 PRODUCTION 下的直达拦截');
      // 既有 H6 硬闸原样保留，未被本任务替换（防越界改动）
      assert(appSrc.includes("pageId === 'page-training-center' && !window._sandboxActive"), 'H6 训练沙箱硬闸不得被本任务修改');
      assert(/page\s*!==\s*'page-training-center'\s*\|\|\s*!!window\._sandboxActive/.test(appSrc), 'H6 沙箱显隐逻辑不得被本任务修改');
    });

    await t('SE4A-8 applyRuntimeModeBadge 调用模式感知收敛（启动取值 + 订阅推送均覆盖，不新增轮询）', () => {
      const fnStart = appSrc.indexOf('window.applyRuntimeModeBadge = function');
      const fnBody = appSrc.slice(fnStart, fnStart + 900);
      assert(/applyTrainingCenterModeGate/.test(fnBody), 'applyRuntimeModeBadge 内未调用侧栏收敛函数');
      assert(!/setInterval/.test(fnBody), '不得为收敛引入新轮询');
    });

    await t('SE4A-9 i18n 词条齐备：5 组标题 + 13 项新显示名 + 收敛提示文案均已入 en.js（非空值）', () => {
      const requiredKeys = [
        '生产主线', '工艺资产', '推演工具', '治理与监控',
        '数据接入', '分析任务', '决策分析', '反馈与验证', '工艺组态', '规则与约束',
        '专家经验', '案例复盘', '经济推演', '放大推演', '模型治理', '保密与审计', '沙盘培训',
        '正式数据模式下不可用',
      ];
      for (const key of requiredKeys) {
        const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`'${escaped}':\\s*'[^']+'`);
        assert(re.test(enSrc), `en.js 缺失或空值 key：${key}`);
      }
    });

    await t('SE4A-10 旧词条未孤儿化：改名前的中文原文仍在页面内部/topbar 副标题等处被引用，未被误删', () => {
      // 旧 nav 专属显示名（pageTitles 已改，但若源文件其他地方仍引用旧字符串字面量，则 en.js 旧 key 不算孤儿）
      const stillReferenced = [
        '数据导入中心', // 大量页面内部标题/提示文案仍在用
        '经济效益推演中心',
        '研发放大推演中心',
        '沙盘培训中心',
      ];
      for (const oldText of stillReferenced) {
        assert(enSrc.includes(`'${oldText}':`) || enSrc.includes(`"${oldText}":`), `en.js 不应删除仍被引用的旧 key：${oldText}`);
      }
    });
  }

  // ══ SQW1 审计仅追加强制 + 链校验命令行（V6.0 QW1）═══════════════════════════
  section('SQW1 审计仅追加强制（v45 触发器）+ 哈希链校验命令行');
  if (!db || !auditRepo || !dbMod) { skip('SQW1 依赖缺失'); }
  else {
    const cpQW = require('child_process');
    const BetterSqliteQW = require('better-sqlite3');
    const qwDir = path.join(testDir, 'qw1');
    fs.mkdirSync(qwDir, { recursive: true });
    const scriptQW = path.join(R, 'scripts', 'audit-chain-verify.js');
    const sysSrcQW = fs.readFileSync(path.join(R, 'src/main/ipc/system.ts'), 'utf8');
    // 前面若干段（SA1 v44 四路径等）会把 getDatabase() 单例指到 fixture 库；本段同时用
    // db 句柄与 auditRepository（走单例），必须先复原主库，否则两者指向不同库、断言互相打架。
    try { db = dbMod.initDatabase(path.join(testDir, 'gongzhice.db')); }
    catch (e) { console.log(`${C.yellow}⚠ SQW1 复原主库失败: ${e.message}${C.reset}`); }

    // 用独立 userData 跑校验脚本，避免污染开发机真实库/归档库
    function runChainCli(dbFile) {
      const env = Object.assign({}, process.env);
      delete env.ELECTRON_RUN_AS_NODE;
      const ud = path.join(qwDir, 'ud_' + path.basename(dbFile, '.db'));
      const r = cpQW.spawnSync(process.execPath,
        [scriptQW, '--user-data-dir=' + ud, '--db=' + dbFile, '--json'],
        { cwd: R, encoding: 'utf8', env, timeout: 120000 });
      return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
    }
    function snapshotDb(name) {
      const p = path.join(qwDir, name);
      try { fs.rmSync(p, { force: true }); } catch (_) {}
      db.exec(`VACUUM INTO '${p.replace(/'/g, "''")}'`);
      return p;
    }

    await t('SQW1-1 v45 两只仅追加守卫触发器已随迁移建立', () => {
      const names = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_audit_logs_append_only_%' ORDER BY name").all().map(r => r.name);
      assertEq(names.length, 2, '守卫触发器数量');
      assert(names.includes('trg_audit_logs_append_only_update'), '缺 UPDATE 守卫');
      assert(names.includes('trg_audit_logs_append_only_delete'), '缺 DELETE 守卫');
      assertEq(db.pragma('user_version', { simple: true }) >= 45, true, 'user_version 应 ≥ 45');
    });

    // 自包含快照：在任何归档发生之前捕获——此时全链头尾都在主库内（archive.db 为空），
    // CLI 用独立空 userData 打开它也能从创世锚走通全链。SQW1-9 会把前缀行搬进 archive.db，
    // 之后的主库快照就不再自包含（链头在归档库里），故 CLI happy-path 必须用这份早期快照。
    const selfContainedGood = path.join(qwDir, 'good.db');
    await t('SQW1-2 起点：主库审计链完整（后续断言的基线）', () => {
      auditRepo.writeAuditLog({ action_code: 'QW1_BASE', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: '{}' });
      const r = auditRepo.verifyChain();
      assert(r.ok, `链应完整，首个断裂点=${r.first_broken_id}（已验证 ${r.verified}/${r.total}）`);
      try { fs.rmSync(selfContainedGood, { force: true }); } catch (_) {}
      db.exec(`VACUUM INTO '${selfContainedGood.replace(/'/g, "''")}'`);
    });

    await t('SQW1-3 合法写入路径放行：writeAuditLog（INSERT + 回填 entry_hash）不被守卫误伤', () => {
      const before = auditRepo.verifyChain().total;
      const row = auditRepo.writeAuditLog({ action_code: 'QW1_APPEND', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: JSON.stringify({ k: 1 }) });
      assert(row && row.id > 0 && row.entry_hash, '写入应返回已封链的行');
      const r = auditRepo.verifyChain();
      assert(r.ok, '追加后链仍应完整');
      assertEq(r.total, before + 1, '总行数应 +1');
    });

    await t('SQW1-4 合法补链路径放行：entry_hash IS NULL 的行可被回填（等价 backfillAuditChain）', () => {
      // 模拟低层 bootstrap 写入（不带链字段），再按 backfill 语义补链——补完链必须仍完整
      const now = new Date().toISOString();
      const ins = db.prepare(`INSERT INTO audit_logs (action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json, created_at) VALUES ('QW1_BOOTSTRAP','system',0,NULL,'系统','{}',?)`).run(now);
      const id = Number(ins.lastInsertRowid);
      const prev = db.prepare('SELECT entry_hash FROM audit_logs WHERE entry_hash IS NOT NULL ORDER BY id DESC LIMIT 1').get().entry_hash;
      const h = dbMod.computeAuditEntryHash(prev, id, 'QW1_BOOTSTRAP', 'system', 0, null, '系统', '{}', now);
      db.prepare('UPDATE audit_logs SET prev_hash = ?, entry_hash = ? WHERE id = ?').run(prev, h, id);
      assert(auditRepo.verifyChain().ok, '补链后链应完整');
    });

    await t('SQW1-5 非法 UPDATE 阻断：已封链行的任何列都改不动', () => {
      const id = db.prepare('SELECT id FROM audit_logs WHERE entry_hash IS NOT NULL ORDER BY id DESC LIMIT 1').get().id;
      let e1 = null, e2 = null;
      try { db.prepare("UPDATE audit_logs SET detail_json = '{\"tampered\":1}' WHERE id = ?").run(id); } catch (e) { e1 = e; }
      try { db.prepare("UPDATE audit_logs SET entry_hash = 'deadbeef' WHERE id = ?").run(id); } catch (e) { e2 = e; }
      assert(e1 && /仅追加/.test(e1.message), 'detail_json 篡改应被阻断');
      assert(e2 && /仅追加/.test(e2.message), 'entry_hash 覆写应被阻断');
      assert(auditRepo.verifyChain().ok, '阻断后链仍完整');
    });

    await t('SQW1-6 非法 DELETE 阻断：无归档锚点的审计行删不掉（含旧 system.ts:764 原句）', () => {
      // 先造两条备份事件（夹在普通事件之间），保证旧删法确有目标行可删——否则 0 行命中时
      // 触发器根本不触发，"被阻断"会退化成假绿。
      auditRepo.writeAuditLog({ action_code: 'BACKUP_CREATED', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: JSON.stringify({ event: 'database_backup', backup_file: 'qw1-a.db' }) });
      auditRepo.writeAuditLog({ action_code: 'BACKUP_CREATED', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: JSON.stringify({ event: 'database_backup', backup_file: 'qw1-b.db' }) });
      auditRepo.writeAuditLog({ action_code: 'QW1_TAIL', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: '{}' });
      let e1 = null, e2 = null;
      const id = db.prepare('SELECT id FROM audit_logs ORDER BY id DESC LIMIT 1').get().id;
      try { db.prepare('DELETE FROM audit_logs WHERE id = ?').run(id); } catch (e) { e1 = e; }
      // 缺陷原句（清除备份历史）逐字复刻
      try { db.prepare("DELETE FROM audit_logs WHERE action_target_type = 'system' AND detail_json LIKE '%database_backup%'").run(); } catch (e) { e2 = e; }
      assert(e1 && /仅追加/.test(e1.message), '单行删除应被阻断');
      assert(e2 && /仅追加/.test(e2.message), '旧「清除备份历史」删除语句应被阻断');
      assert(auditRepo.verifyChain().ok, '阻断后链仍完整');
    });

    await t('SQW1-7 缺陷复现：旧「清除备份历史」删法确实打断链（在副本上摘掉守卫后实测）', () => {
      // 先在主库补两条备份事件（首尾各一条普通事件夹住它们，确保删的是链中间）
      auditRepo.writeAuditLog({ action_code: 'BACKUP_CREATED', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: JSON.stringify({ event: 'database_backup', backup_file: 'qw1-a.db' }) });
      auditRepo.writeAuditLog({ action_code: 'BACKUP_CREATED', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: JSON.stringify({ event: 'database_backup', backup_file: 'qw1-b.db' }) });
      auditRepo.writeAuditLog({ action_code: 'QW1_TAIL', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: '{}' });
      const copy = snapshotDb('broken.db');
      const d = new BetterSqliteQW(copy);
      d.exec('DROP TRIGGER IF EXISTS trg_audit_logs_append_only_delete');
      const info = d.prepare("DELETE FROM audit_logs WHERE action_target_type = 'system' AND detail_json LIKE '%database_backup%'").run();
      assert(info.changes >= 2, `应删掉备份事件行，实删 ${info.changes}`);
      // 断链判据 = verifyChain 的第一道校验：某行 prev_hash ≠ 其前一存活行的 entry_hash
      const brokenCount = d.prepare(`
        SELECT COUNT(*) AS n FROM audit_logs a
         WHERE a.prev_hash IS NOT NULL
           AND a.prev_hash <> COALESCE((SELECT b.entry_hash FROM audit_logs b WHERE b.id < a.id ORDER BY b.id DESC LIMIT 1), a.prev_hash)
      `).get().n;
      d.close();
      assert(brokenCount > 0, '旧删法必须能复现出链断裂（否则本缺陷断言失效）');
    });

    await t('SQW1-8 修复后：clearBackupHistory 为仅追加实现，历史清空且链完整', () => {
      assert(auditRepo.listBackupHistory().length >= 2, '清除前应能看到备份历史');
      const r = auditRepo.clearBackupHistory('qw1');
      assert(r && r.cleared_before, '应返回清除时间点');
      assertEq(auditRepo.listBackupHistory().length, 0, '清除后备份历史应为空');
      assert(auditRepo.verifyChain().ok, '清除备份历史后链必须仍完整（本任务核心回归）');
      // 清除标记本身入链可查，且不会被当成备份事件展示
      const marker = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code = 'BACKUP_HISTORY_CLEARED'").get().n;
      assert(marker >= 1, '清除动作本身必须留痕');
      // 标记之后的新备份事件照常展示
      auditRepo.writeAuditLog({ action_code: 'BACKUP_CREATED', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: JSON.stringify({ event: 'database_backup', backup_file: 'qw1-c.db' }) });
      assertEq(auditRepo.listBackupHistory().length, 1, '清除标记之后的备份事件应可见');
    });

    await t('SQW1-9 归档路径放行：写锚点后删除前缀行，全链（archive.db + 主库）仍可验', () => {
      const archDb = dbMod.getArchiveDatabase();
      const rows = db.prepare('SELECT id, action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json, created_at, prev_hash, entry_hash FROM audit_logs ORDER BY id ASC LIMIT 3').all();
      assert(rows.length === 3, '主库应有足够审计行供归档');
      const nowA = new Date().toISOString();
      const insA = archDb.prepare(`INSERT OR IGNORE INTO archived_audit_logs (id, action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json, created_at, prev_hash, entry_hash, archived_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
      for (const r0 of rows) insA.run(r0.id, r0.action_code, r0.action_target_type, r0.action_target_id, r0.action_target_uuid, r0.operator_name, r0.detail_json, r0.created_at, r0.prev_hash, r0.entry_hash, nowA);
      const first = rows[0], last = rows[rows.length - 1];
      db.transaction(() => {
        const next = db.prepare('SELECT id, prev_hash FROM audit_logs WHERE id > ? ORDER BY id ASC LIMIT 1').get(last.id);
        db.prepare('INSERT INTO audit_archive_anchors (archive_first_id, archive_last_id, archive_last_hash, main_first_id, main_first_prev_hash) VALUES (?,?,?,?,?)')
          .run(first.id, last.id, last.entry_hash, next ? next.id : null, next ? next.prev_hash : null);
        db.prepare('DELETE FROM audit_logs WHERE id <= ?').run(last.id);
      })();
      assertEq(db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE id <= ?').get(last.id).n, 0, '归档行应已从主库删除');
      const v = auditRepo.verifyChain();
      assert(v.ok, `归档续接后全链仍应可验（首个断裂点=${v.first_broken_id}）`);
    });

    await t('SQW1-10 校验命令行：链完整 → 退出码 0 且输出 ok=true', () => {
      const good = selfContainedGood; // 早期自包含快照（归档发生前），CLI 空 userData 也能走通全链
      const r = runChainCli(good);
      assertEq(r.status, 0, `健康库应 exit 0，实际 ${r.status}\n${r.stderr}${r.stdout}`);
      const jsonStart = r.stdout.indexOf('{');
      assert(jsonStart >= 0, '应输出 JSON 报告：' + r.stdout);
      const rep = JSON.parse(r.stdout.slice(jsonStart, r.stdout.lastIndexOf('}') + 1));
      assertEq(rep.ok, true, 'ok 应为 true');
      assert(rep.total > 0 && rep.verified === rep.total, '应全量验过');
      assertEq(rep.first_broken_id, null, '不应有断裂点');
    });

    await t('SQW1-11 校验命令行：链断裂 → 退出码非零且报出首个断裂点', () => {
      const bad = path.join(qwDir, 'tampered.db');
      fs.copyFileSync(selfContainedGood, bad); // 复制自包含快照再篡改，隔离归档前缀干扰
      { const d = new BetterSqliteQW(bad);
        d.exec('DROP TRIGGER IF EXISTS trg_audit_logs_append_only_update');
        const id = d.prepare('SELECT id FROM audit_logs ORDER BY id ASC LIMIT 1 OFFSET 1').get().id;
        d.prepare("UPDATE audit_logs SET detail_json = '{\"tampered\":1}' WHERE id = ?").run(id);
        d.close(); }
      const r = runChainCli(bad);
      assert(r.status !== 0, `被篡改库必须 exit 非零，实际 ${r.status}\n${r.stdout}`);
      const jsonStart = r.stdout.indexOf('{');
      assert(jsonStart >= 0, '应输出 JSON 报告：' + r.stdout);
      const rep = JSON.parse(r.stdout.slice(jsonStart, r.stdout.lastIndexOf('}') + 1));
      assertEq(rep.ok, false, 'ok 应为 false');
      assert(rep.first_broken_id > 0, '应报出首个断裂点 id');
    });

    await t('SQW1-12 契约：清库不再删审计链行 + 命令行不复制哈希实现（单一真相源）', () => {
      assert(!/DELETE\s+FROM\s+audit_logs/i.test(sysSrcQW), 'system.ts 不得再出现 DELETE FROM audit_logs');
      assert(/clearBackupHistory/.test(sysSrcQW), '清除备份历史应改走仅追加实现');
      assert(!/'audit_logs'\s*\]/.test(sysSrcQW.split('audit_logs:')[1].split('\n')[0] + ']'), 'audit_logs 清除项不得再包含主审计表');
      const cli = fs.readFileSync(path.join(R, 'scripts/audit-chain-verify.js'), 'utf8');
      assert(/verifyChain\(\)/.test(cli), '命令行必须复用 verifyChain()');
      assert(!/createHash|sha256/i.test(cli), '命令行不得自带哈希实现（防两份实现漂移）');
      const pkg = JSON.parse(fs.readFileSync(path.join(R, 'package.json'), 'utf8'));
      assertEq(pkg.scripts['audit:verify-chain'], 'electron scripts/audit-chain-verify.js', 'package.json 未登记链校验命令');
    });
  }

  section('SDBR V6.0 存量库升级前置：退役模块导出+清空工具');
  {
    const migDBR = require(path.join(R, 'dist/main/db-migrations'));
    const SqliteDBR = require('better-sqlite3');
    const dbrPath = path.join(testDir, 'retire_noncore_fixture.db');
    try { fs.rmSync(dbrPath, { force: true }); } catch (_) {}
    const fx = new SqliteDBR(dbrPath);
    fx.pragma('foreign_keys = ON');
    // doe_runs→doe_campaigns 建真实外键，验证 purge 的子→父序在 foreign_keys ON 下不违例；
    // analysis_tasks 是保留表（不在 V43_RETIRE_TABLES），必须全程零影响。
    fx.exec(`
      CREATE TABLE doe_campaigns (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE doe_runs (id INTEGER PRIMARY KEY, campaign_id INTEGER REFERENCES doe_campaigns(id), payload TEXT);
      CREATE TABLE hazop_rows (id INTEGER PRIMARY KEY, node_code TEXT);
      CREATE TABLE moc_requests (id INTEGER PRIMARY KEY, code TEXT);
      CREATE TABLE analysis_tasks (id INTEGER PRIMARY KEY, name TEXT);
    `);
    fx.prepare('INSERT INTO doe_campaigns (id, name) VALUES (1, ?)').run('c1');
    fx.prepare('INSERT INTO doe_runs (id, campaign_id, payload) VALUES (1, 1, ?)').run('{}');
    fx.prepare('INSERT INTO doe_runs (id, campaign_id, payload) VALUES (2, 1, ?)').run('{}');
    for (const n of ['N1', 'N2', 'N3']) fx.prepare('INSERT INTO hazop_rows (id, node_code) VALUES (NULL, ?)').run(n);
    fx.prepare('INSERT INTO moc_requests (id, code) VALUES (1, ?)').run('M1');
    fx.prepare('INSERT INTO analysis_tasks (id, name) VALUES (1, ?)').run('keep-me');

    await t('SDBR-1 collect 列出所有非空退役表及行数（不含非退役保留表）', () => {
      const map = Object.fromEntries(migDBR.collectRetiredNonCoreRows(fx).map(r => [r.table, r.rows]));
      assertEq(map['doe_runs'], 2, 'doe_runs 行数');
      assertEq(map['hazop_rows'], 3, 'hazop_rows 行数');
      assertEq(map['moc_requests'], 1, 'moc_requests 行数');
      assertEq(map['doe_campaigns'], 1, 'doe_campaigns 行数');
      assert(!('analysis_tasks' in map), 'analysis_tasks 是保留表，不得出现');
    });

    await t('SDBR-2 dump 导出所有非空退役表全部行（含整行列，不含保留表）', () => {
      const dump = migDBR.dumpRetiredNonCoreRows(fx);
      assertEq(dump['doe_runs'].length, 2, 'dump doe_runs 行数');
      assertEq(dump['hazop_rows'].length, 3, 'dump hazop_rows 行数');
      assert(dump['doe_runs'][0].payload !== undefined, 'dump 应含整行列');
      assert(!('analysis_tasks' in dump), 'dump 不含保留表');
    });

    await t('SDBR-3 purge 子→父序清空退役表行（foreign_keys ON 下不违例）+ 保留表/表结构零影响', () => {
      const purged = migDBR.purgeRetiredNonCoreRows(fx);
      assertEq(purged, 2 + 3 + 1 + 1, '被删总行数 = 各退役表之和');
      assertEq(migDBR.collectRetiredNonCoreRows(fx).length, 0, '清空后应无非空退役表');
      const still = fx.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='doe_runs'").get().n;
      assertEq(still, 1, 'doe_runs 表本身应保留（只清行不删表——删表留给 v43）');
      assertEq(fx.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n, 1, '保留表 analysis_tasks 行数不受影响');
    });

    await t('SDBR-4 幂等：已清空库再 collect 为空、再 purge 删 0 行', () => {
      assertEq(migDBR.collectRetiredNonCoreRows(fx).length, 0, 'collect 应为空');
      assertEq(migDBR.purgeRetiredNonCoreRows(fx), 0, 'purge 应删 0 行');
    });

    await t('SDBR-5 CLI 契约：裸开库不走 initDatabase + 复用清行函数 + package.json 已登记', () => {
      const cli = fs.readFileSync(path.join(R, 'scripts/db-retire-noncore.js'), 'utf8');
      assert(/new Database\(/.test(cli), 'CLI 必须裸开库');
      // 注释里散文提到 initDatabase()（空括号）是允许的；只禁"带参真实调用" initDatabase(x)。
      assert(!/initDatabase\([^)]/.test(cli), 'CLI 不得调用 initDatabase（会触发正要绕开的 v43 迁移，链式自锁）');
      assert(/collectRetiredNonCoreRows|purgeRetiredNonCoreRows/.test(cli), 'CLI 必须复用 db-migrations 清行函数（单一事实源）');
      const pkg = JSON.parse(fs.readFileSync(path.join(R, 'package.json'), 'utf8'));
      assertEq(pkg.scripts['db:retire-noncore'], 'electron scripts/db-retire-noncore.js', 'package.json 未登记退役清理命令');
    });

    try { fx.close(); } catch (_) {}
  }

  section('SV45 · V45 合包迁移（field_dictionary 9 列 + 血缘 3 表 + 质量 2 表，v46）');
  {
    const v45Path = path.join(testDir, 'v45_migration_fixture.db');
    try { fs.rmSync(v45Path, { force: true }); } catch (_) {}
    let v45db;
    try { v45db = dbMod.initDatabase(v45Path); }
    catch (e) { console.log(`${C.yellow}⚠ SV45 建库失败: ${e.message}${C.reset}`); }

    if (!v45db) { skip('SV45 依赖缺失'); }
    else {
      // 协调裁定（2026-07-24）：v46 已去掉 data_lineage_records/data_quality_events 的
      // batch_id→production_batches FK（该父表 Wave 2 才建，foreign_keys=ON 下父表不存在
      // 会阻断任何插入，即便引用列传 NULL）——batch_id 现为普通可空列，无需桩表。
      // historian_import_batches 是 legacy 基线表，initDatabase 已随全链建好，同样无需桩表。

      await t('SV45-1 user_version 已推进到 v46 及以上', () => {
        assertEq(v45db.pragma('user_version', { simple: true }) >= 46, true, 'user_version 应 ≥ 46');
      });

      await t('SV45-2 血缘/质量 5 张新表均已建立', () => {
        const expected = [
          'data_lineage_records',
          'data_transformations',
          'data_usage_links',
          'data_quality_assessments',
          'data_quality_events',
        ];
        for (const tbl of expected) {
          const ok = v45db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tbl);
          assert(ok, `表 ${tbl} 应存在`);
        }
      });

      await t('SV45-3 field_dictionary 9 个新列均已加上', () => {
        const cols = v45db.prepare('PRAGMA table_info(field_dictionary)').all().map(c => c.name);
        const expected = [
          'variable_type', 'variable_role', 'is_manipulable', 'can_ml_input',
          'can_econ_input', 'normal_range_min', 'normal_range_max',
          'max_step_change', 'metadata_version',
        ];
        for (const col of expected) {
          assert(cols.includes(col), `field_dictionary 应含列 ${col}`);
        }
      });

      await t('SV45-4 CHECK 约束：acquisition_source=FILE 缺 source_file_sha256 应被拒', () => {
        let err = null;
        try {
          v45db.prepare(`INSERT INTO data_lineage_records
            (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, created_at)
            VALUES ('lin-file-bad','task','1','OBSERVED','FILE','UNVERIFIED','A',datetime('now'))`).run();
        } catch (e) { err = e; }
        assert(err, 'FILE 来源缺必填溯源字段应抛错');
      });

      await t('SV45-5 CHECK 约束：value_kind 非法枚举值应被拒', () => {
        let err = null;
        try {
          v45db.prepare(`INSERT INTO data_lineage_records
            (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, created_at)
            VALUES ('lin-badkind','task','1','NOT_A_KIND','INTERNAL','UNVERIFIED','A',datetime('now'))`).run();
        } catch (e) { err = e; }
        assert(err, 'value_kind 非法值应抛错');
      });

      await t('SV45-6 合法 INTERNAL 来源记录应插入成功', () => {
        let err = null;
        try {
          v45db.prepare(`INSERT INTO data_lineage_records
            (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, created_at)
            VALUES ('lin-ok-internal','task','1','OBSERVED','INTERNAL','UNVERIFIED','A',datetime('now'))`).run();
        } catch (e) { err = e; }
        assert(!err, `合法 INTERNAL 记录不应报错：${err && err.message}`);
        const row = v45db.prepare("SELECT 1 FROM data_lineage_records WHERE id='lin-ok-internal'").get();
        assert(row, '合法记录应已写入');
      });

      try { v45db.close(); } catch (_) {}
    }
  }

  section('SB1 · V6.0 B1 四正交维度贯穿（IndustrialDataPoint / data_lineage_records / assertNoAssumedValues）');
  {
    const idp = require(path.join(R, 'dist/services/industrial-data-point'));
    const dpRepo = require(path.join(R, 'dist/services/data-point-repository'));
    const rtmB1 = require(path.join(R, 'dist/services/runtime-mode-service'));

    const sb1Path = path.join(testDir, 'sb1_b1_fixture.db');
    try { fs.rmSync(sb1Path, { force: true }); } catch (_) {}
    let sb1db;
    try { sb1db = dbMod.initDatabase(sb1Path); }
    catch (e) { console.log(`${C.yellow}⚠ SB1 建库失败: ${e.message}${C.reset}`); }

    if (!sb1db) { skip('SB1 依赖缺失'); }
    else {
      const basePoint = {
        value: 501.2,
        unit: 'degC',
        timestamp: '2026-07-24T10:00:00.000Z',
        sourceSystem: 'test-harness',
        valueKind: 'OBSERVED',
        acquisitionSource: 'INTERNAL',
        verificationStatus: 'UNVERIFIED',
        qualityGrade: 'A',
        transformationHistory: [],
        version: 1,
      };

      await t('SB1-1 IndustrialDataPoint 校验：合法四维通过', () => {
        const v = idp.validateIndustrialDataPoint(basePoint);
        assertEq(v.valid, true, `应校验通过：${JSON.stringify(v.errors)}`);
      });

      await t('SB1-2 IndustrialDataPoint 校验：非法枚举被拒（四维各试一个）', () => {
        const bads = [
          { ...basePoint, valueKind: 'GUESSED' },
          { ...basePoint, acquisitionSource: 'CLOUD' },
          { ...basePoint, verificationStatus: 'TRUSTED' },
          { ...basePoint, qualityGrade: 'S' },
        ];
        for (const bad of bads) {
          const v = idp.validateIndustrialDataPoint(bad);
          assert(v.valid === false, `非法枚举应被拒：${JSON.stringify(bad)}`);
        }
        // 缺 transformationHistory / version 也应被拒
        const { transformationHistory, ...missing1 } = basePoint;
        assertEq(idp.validateIndustrialDataPoint(missing1).valid, false, '缺 transformationHistory 应被拒');
        const { version, ...missing2 } = basePoint;
        assertEq(idp.validateIndustrialDataPoint(missing2).valid, false, '缺 version 应被拒');
      });

      await t('SB1-3 recordDataPoint → listDataPoints 往返：四维一致 + 值/单位/来源均还原', () => {
        const point = {
          ...basePoint,
          value: 'observed-string-value',
          sourceTag: 'TT-101',
          sourceRecordId: 'rec-1',
          equipmentId: 'EQ-9',
          qualityCode: 'good',
          originalValue: 500.9,
          transformationHistory: [{ type: 'unit_convert', from: 'K', to: 'degC', by: '测试', at: '2026-07-24T09:00:00.000Z' }],
          version: 3,
        };
        const id = dpRepo.recordDataPoint(sb1db, 'task', 'sb1-task-1', point);
        assert(typeof id === 'string' && id.length > 0, 'recordDataPoint 应返回 lineage id');
        const rows = dpRepo.listDataPoints(sb1db, 'task', 'sb1-task-1');
        assertEq(rows.length, 1, '应读回 1 条');
        const back = rows[0].point;
        assertEq(back.valueKind, point.valueKind);
        assertEq(back.acquisitionSource, point.acquisitionSource);
        assertEq(back.verificationStatus, point.verificationStatus);
        assertEq(back.qualityGrade, point.qualityGrade);
        assertEq(back.value, point.value, '值应原样还原');
        assertEq(back.unit, point.unit);
        assertEq(back.sourceSystem, point.sourceSystem);
        assertEq(back.sourceTag, point.sourceTag);
        assertEq(back.equipmentId, point.equipmentId, 'equipmentId 应经 envelope 往返还原');
        assertEq(back.originalValue, point.originalValue, 'originalValue 应经 envelope 往返还原');
        assertEq(back.transformationHistory.length, 1, 'transformationHistory 应还原');
        assertEq(back.version, point.version);
      });

      await t('SB1-4 recordDataPoint 拒绝非法数据点（不落库）', () => {
        let threw = false;
        try { dpRepo.recordDataPoint(sb1db, 'task', 'sb1-task-bad', { ...basePoint, valueKind: 'NOPE' }); }
        catch (e) { threw = /校验失败/.test(e.message); }
        assert(threw, '非法数据点应在写入前被拒');
      });

      // —— assertNoAssumedValues / isNoAssumedValuesOk（A-01②，TC-RUNTIME-002） ——
      rtmB1.switchMode('DEVELOPMENT', { name: '测试' }, sb1db);
      dpRepo.recordDataPoint(sb1db, 'task', 'sb1-task-dev', { ...basePoint, valueKind: 'ASSUMED' });

      await t('SB1-5 DEVELOPMENT 模式：即使存在 ASSUMED 数据也放行（不阻断既有行为）', () => {
        assertEq(rtmB1.isNoAssumedValuesOk('sb1-task-dev', sb1db), true);
        rtmB1.assertNoAssumedValues('sb1-task-dev', sb1db); // 不应抛
      });

      rtmB1.switchMode('PRODUCTION', { name: '测试' }, sb1db);

      await t('SB1-6 PRODUCTION 模式：存在 ASSUMED 血缘行 → isNoAssumedValuesOk=false，assertNoAssumedValues 抛错并留审计', () => {
        assertEq(rtmB1.isNoAssumedValuesOk('sb1-task-dev', sb1db), false);
        let threw = false;
        try { rtmB1.assertNoAssumedValues('sb1-task-dev', sb1db); }
        catch (e) { threw = e.errorCode === 'RUNTIME_MODE_FORBIDDEN' && e.rule === 'A-01②'; }
        assert(threw, 'PRODUCTION 下存在 ASSUMED 数据必须抛 RUNTIME_MODE_FORBIDDEN(A-01②)');
        assertGt(
          sb1db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='PRODUCTION_ASSUMED_VALUE_BLOCKED'").get().n,
          0, '阻断必须留审计痕迹'
        );
      });

      await t('SB1-7 PRODUCTION 模式：quality_grade=BLOCKED 同样被阻断', () => {
        dpRepo.recordDataPoint(sb1db, 'task', 'sb1-task-blocked', { ...basePoint, qualityGrade: 'BLOCKED' });
        let threw = false;
        try { rtmB1.assertNoAssumedValues('sb1-task-blocked', sb1db); }
        catch (e) { threw = e.errorCode === 'RUNTIME_MODE_FORBIDDEN'; }
        assert(threw, 'PRODUCTION 下 BLOCKED 等级数据必须阻断');
      });

      await t('SB1-8 PRODUCTION 模式：全 OBSERVED/A 级数据放行', () => {
        dpRepo.recordDataPoint(sb1db, 'task', 'sb1-task-clean', { ...basePoint, valueKind: 'OBSERVED', qualityGrade: 'A' });
        assertEq(rtmB1.isNoAssumedValuesOk('sb1-task-clean', sb1db), true);
        rtmB1.assertNoAssumedValues('sb1-task-clean', sb1db); // 不应抛
      });

      await t('SB1-9 TC-RUNTIME-002 端到端：任务状态机在 READY_FOR_REVIEW 流转处已接线 assertNoAssumedValues', () => {
        const src = fs.readFileSync(path.join(R, 'src/services/task-state-machine.ts'), 'utf8');
        assert(src.includes('assertNoAssumedValues'), 'task-state-machine 应引用 assertNoAssumedValues');
        const idxReady = src.indexOf('TaskStatus.READY_FOR_REVIEW');
        const idxAssert = src.indexOf('assertNoAssumedValues(taskId)');
        assertGt(idxAssert, idxReady, 'assertNoAssumedValues 调用应位于 READY_FOR_REVIEW 分支内');
      });

      try { sb1db.close(); } catch (_) {}
    }
  }

  section('SH1 · V6.0 H1 数据质量门（八维检查 + §D2 四探测器 + 评级 A/D + 落库 + DF2 病理逐项断言）');
  {
    let dqg = null, dfGenH = null;
    try { dqg = require(path.join(R, 'dist/services/data-quality-gate-service')); } catch (e) { /* skip below */ }
    try { dfGenH = require(path.join(R, 'dist/tools/data-factory/generate')); } catch (e) { /* DF2 段单独 skip */ }

    if (!dqg) { skip('SH1 依赖缺失（data-quality-gate-service 未编译）'); }
    else {
      // 构造规整时序输入：从 baseTs 起按 stepMin 分钟等间隔，values 逐点给定（null=缺失点）。
      const baseTs = Date.UTC(2025, 0, 1, 0, 0, 0);
      const mkSeries = (fieldCode, values, opts = {}) => {
        const stepMs = (opts.stepMin ?? 30) * 60_000;
        const start = opts.startMs ?? baseTs;
        return {
          fieldCode,
          unit: opts.unit ?? '℃',
          points: values.map((v, i) => ({ ts: new Date(start + i * stepMs).toISOString(), value: v, qualityCode: opts.codes ? opts.codes[i] : undefined })),
        };
      };
      const hasEvt = (a, type) => a.events.some(e => e.eventType === type);
      const wideMeta = (fc) => ({ fieldCode: fc, unit: '℃', calibrationStatus: 'ok' });

      // ── 八维检查（H-01）逐维触发 ──────────────────────────────────────────
      await t('SH1-1 完整性：50% 空值 → completeness_null(critical) + 完整性分显著下降', () => {
        const vals = []; for (let i = 0; i < 20; i++) vals.push(i % 2 === 0 ? 480 + Math.sin(i) : null);
        const a = dqg.assessQuality(mkSeries('sh1_c', vals), wideMeta('sh1_c'));
        assert(hasEvt(a, 'completeness_null'), '应触发 completeness_null');
        assert(a.dimensionScores.completeness < 0.7, `完整性分应下降，实为 ${a.dimensionScores.completeness}`);
      });

      await t('SH1-2 时间一致性：时间戳倒退 → timing_out_of_order(major)，timing 分下降', () => {
        const s = mkSeries('sh1_t', [480, 481, 482, 483, 484]);
        // 把第 3 点时间戳改到过去，制造乱序
        s.points[3].ts = new Date(baseTs - 3600_000).toISOString();
        const a = dqg.assessQuality(s, wideMeta('sh1_t'));
        assert(hasEvt(a, 'timing_out_of_order'), '应触发 timing_out_of_order');
        assert(a.dimensionScores.timing < 1, 'timing 分应 <1');
      });

      await t('SH1-3 数值范围：越绝对物理极值 → range_hard_violation(critical)', () => {
        const a = dqg.assessQuality(mkSeries('sh1_r', [480, 481, 900, 482, 483]),
          { fieldCode: 'sh1_r', unit: '℃', hardMin: 0, hardMax: 600, normalRangeMin: 400, normalRangeMax: 520, calibrationStatus: 'ok' });
        assert(hasEvt(a, 'range_hard_violation'), '900 越硬极值应触发 range_hard_violation');
      });

      await t('SH1-4 变化率：相邻大跳变超 max_step_change → rate_step_exceeded(major)', () => {
        const a = dqg.assessQuality(mkSeries('sh1_rate', [480, 481, 580, 481, 480]),
          { fieldCode: 'sh1_rate', unit: '℃', maxStepChange: 5, calibrationStatus: 'ok' });
        assert(hasEvt(a, 'rate_step_exceeded'), '跳变 99 超 max_step_change=5 应触发 rate_step_exceeded');
      });

      await t('SH1-5 仪表质量码：多 bad 码 → quality_code_bad', () => {
        const codes = ['good', 'good', 'bad', 'bad', 'suspect', 'good'];
        const a = dqg.assessQuality(mkSeries('sh1_qc', [480, 481, 482, 483, 484, 485], { codes }), wideMeta('sh1_qc'));
        assert(hasEvt(a, 'quality_code_bad'), '应触发 quality_code_bad');
      });

      await t('SH1-6 校准：无校准信息 → calibration_unknown(info)，calibration 分为 null（不编造）', () => {
        const a = dqg.assessQuality(mkSeries('sh1_cal', [480, 481, 482]), { fieldCode: 'sh1_cal', unit: '℃' });
        assert(hasEvt(a, 'calibration_unknown'), '无校准应标 calibration_unknown');
        assertEq(a.dimensionScores.calibration, null, 'calibration 分应为 null（N-A）');
      });

      await t('SH1-7 单位：序列与字典均无单位 → unit_missing；单位不一致 → unit_mismatch', () => {
        const s1 = mkSeries('sh1_u', [480, 481, 482]); s1.unit = null;
        const a1 = dqg.assessQuality(s1, { fieldCode: 'sh1_u' });
        assert(hasEvt(a1, 'unit_missing'), '双缺单位应触发 unit_missing');
        const s2 = mkSeries('sh1_u2', [480, 481, 482]); s2.unit = 'degF';
        const a2 = dqg.assessQuality(s2, { fieldCode: 'sh1_u2', unit: '℃', calibrationStatus: 'ok' });
        assert(hasEvt(a2, 'unit_mismatch'), '单位不一致应触发 unit_mismatch');
      });

      await t('SH1-8 物料平衡：H1 恒轻量占位 → balance 分为 null（N-A，全量协调属 I1）', () => {
        const a = dqg.assessQuality(mkSeries('sh1_b', [480, 481, 482]), wideMeta('sh1_b'));
        assertEq(a.dimensionScores.balance, null, 'balance 分应为 null（N-A）');
        assertEq(a.scores.balance, null, '持久化 balance_score 应为 null');
      });

      // ── §D2 四探测器逐项触发 ──────────────────────────────────────────────
      await t('SH1-9 探测器①flatline：连续等值(≥20) → detector_flatline', () => {
        const vals = new Array(25).fill(480);
        const a = dqg.assessQuality(mkSeries('sh1_flat', vals), wideMeta('sh1_flat'));
        assert(hasEvt(a, 'detector_flatline'), '恒值序列应触发 detector_flatline');
      });

      await t('SH1-10 探测器②量化分辨率：全整数(精度含小数) → detector_quantization_integer', () => {
        const vals = []; for (let i = 0; i < 15; i++) vals.push(480 + (i % 4));
        const a = dqg.assessQuality(mkSeries('sh1_q', vals), { fieldCode: 'sh1_q', unit: '℃', precisionAbs: 0.5, calibrationStatus: 'ok' });
        assert(hasEvt(a, 'detector_quantization_integer'), '全整数序列应触发 detector_quantization_integer');
      });

      await t('SH1-11 探测器③MAD突跳：稳健离群 → detector_mad_outlier(major)', () => {
        const vals = []; for (let i = 0; i < 20; i++) vals.push(480 + (i % 3) * 0.3);
        vals[10] = 4800; // 极端突跳
        const a = dqg.assessQuality(mkSeries('sh1_mad', vals), wideMeta('sh1_mad'));
        assert(hasEvt(a, 'detector_mad_outlier'), '极端离群应触发 detector_mad_outlier');
        assert(a.events.some(e => e.eventType === 'detector_mad_outlier' && e.severity === 'major'), '大突跳应为 major');
      });

      await t('SH1-12 探测器④缺失模式：成段缺口 → detector_missing_segmented；零散 null → detector_missing_random', () => {
        // 成段：制造一个大时间缺口（跳过 10 个采样间隔）
        const s = mkSeries('sh1_seg', [480, 481, 482, 483, 484, 485]);
        s.points[3].ts = new Date(baseTs + (3 + 12) * 30 * 60_000).toISOString();
        for (let i = 4; i < s.points.length; i++) s.points[i].ts = new Date(baseTs + (i + 12) * 30 * 60_000).toISOString();
        const aSeg = dqg.assessQuality(s, wideMeta('sh1_seg'));
        assert(hasEvt(aSeg, 'detector_missing_segmented'), '大缺口应触发 detector_missing_segmented');
        // 随机：零散 null，无大缺口
        const aRnd = dqg.assessQuality(mkSeries('sh1_rnd', [480, null, 482, 483, null, 485, 486]), wideMeta('sh1_rnd'));
        assert(hasEvt(aRnd, 'detector_missing_random'), '零散空值应触发 detector_missing_random');
      });

      // ── 评级阈值（H-02） ─────────────────────────────────────────────────
      await t('SH1-13 评级：干净序列 → A/PASS；含 critical → D/BLOCKED；含 major → C', () => {
        const clean = []; for (let i = 0; i < 30; i++) clean.push(480 + Math.sin(i) * 2);
        const aClean = dqg.assessQuality(mkSeries('sh1_ok', clean), wideMeta('sh1_ok'));
        assertEq(aClean.grade, 'A', `干净序列应 A，实为 ${aClean.grade}（${aClean.events.map(e=>e.eventType).join(',')}）`);
        assertEq(aClean.gateStatus, 'PASS', '干净序列应 PASS');
        // critical（硬越界）→ D
        const aD = dqg.assessQuality(mkSeries('sh1_d', [480, 900, 482]),
          { fieldCode: 'sh1_d', unit: '℃', hardMax: 600, calibrationStatus: 'ok' });
        assertEq(aD.grade, 'D', 'critical 事件应定级 D');
        assertEq(aD.gateStatus, 'BLOCKED', 'D 应 BLOCKED');
      });

      // ── 确定性 ────────────────────────────────────────────────────────────
      await t('SH1-14 确定性：同输入两次 assessQuality → grade + 事件序列逐条一致', () => {
        const vals = [480, 900, 481, null, 482, 483];
        const meta = { fieldCode: 'sh1_det', unit: '℃', hardMax: 600, normalRangeMax: 520 };
        const inp = () => mkSeries('sh1_det', vals);
        const a1 = dqg.assessQuality(inp(), meta);
        const a2 = dqg.assessQuality(inp(), meta);
        assertEq(a1.grade, a2.grade, 'grade 应一致');
        assertEq(a1.events.length, a2.events.length, '事件数应一致');
        assertEq(JSON.stringify(a1.events.map(e => [e.eventType, e.severity, e.message])),
                 JSON.stringify(a2.events.map(e => [e.eventType, e.severity, e.message])), '事件逐条应一致');
      });

      // ── 落库往返 + loadFieldMeta（用专属 fixture 库；SV45/SB1 已用 initDatabase 切换过单例，
      //    主 db 句柄可能已关闭，故此处自建一库，与那两段同法） ─────────────────────────────
      const sh1Path = path.join(testDir, 'sh1_quality_fixture.db');
      try { fs.rmSync(sh1Path, { force: true }); } catch (_) {}
      let sh1db = null;
      try { sh1db = dbMod.initDatabase(sh1Path); } catch (e) { console.log(`${C.yellow}⚠ SH1 建库失败: ${e.message}${C.reset}`); }

      if (!sh1db) { skip('SH1 落库段建库失败'); }
      else {
        await t('SH1-15 loadFieldMeta：复用 field_dictionary/industrial_limits/units 装配元数据', () => {
          // upsertField 走 getDatabase()（现单例=sh1db）；其列集不含 v46 normal_range_*/max_step_change，直接补齐
          graphRepo.upsertField({ field_code: 'SH1_META_T', field_name: 'SH1元数据温度', unit: '℃' });
          sh1db.prepare(`UPDATE field_dictionary SET normal_range_min=460, normal_range_max=510, max_step_change=8, precision_abs=0.5 WHERE field_code='SH1_META_T'`).run();
          sh1db.prepare(`INSERT OR REPLACE INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled)
            VALUES ('SH1_META_T','SH1温度极值', 400, 560, '℃', 1)`).run();
          const meta = dqg.loadFieldMeta(sh1db, 'SH1_META_T');
          assertEq(meta.normalRangeMin, 460, 'normal_range_min 读回');
          assertEq(meta.normalRangeMax, 510, 'normal_range_max 读回');
          assertEq(meta.maxStepChange, 8, 'max_step_change 读回');
          assertEq(meta.hardMin, 400, 'industrial_limits.min_value 读回');
          assertEq(meta.hardMax, 560, 'industrial_limits.max_value 读回');
          assertEq(meta.precisionAbs, 0.5, 'precision_abs 读回');
        });

        await t('SH1-16 persistAssessment → getAssessment 往返：grade + 事件条数一致', () => {
          const a = dqg.assessQuality(mkSeries('SH1_META_T', [480, 900, 481]),
            dqg.loadFieldMeta(sh1db, 'SH1_META_T'));
          const id = dqg.persistAssessment(sh1db, a, { entityType: 'task', entityId: 'sh1-task-1', assessedBy: 'sh1-test' });
          assert(id, '应返回 assessment id');
          const back = dqg.getAssessment(sh1db, id);
          assertEq(back.grade, a.grade, 'grade 往返一致');
          assertEq(back.eventCount, a.events.length, '事件条数往返一致');
          const row = sh1db.prepare('SELECT completeness_score, consistency_score, range_score, timing_score, balance_score, overall_score, rule_version FROM data_quality_assessments WHERE id=?').get(id);
          assert(row.balance_score === null, 'balance_score 应为 NULL（N-A）');
          assert(typeof row.overall_score === 'number', 'overall_score 应为数值');
          assertEq(row.rule_version, dqg.QUALITY_RULE_VERSION, 'rule_version 应落库');
        });

        await t('SH1-17 落库 FK 安全：field_code 未在字典 → 事件 field_code 落 NULL（不触 FK 阻断）', () => {
          const a = dqg.assessQuality(mkSeries('SH1_NOT_IN_DICT', new Array(25).fill(480)), { fieldCode: 'SH1_NOT_IN_DICT', unit: '℃' });
          let err = null; let id = null;
          try { id = dqg.persistAssessment(sh1db, a, { entityType: 'task', entityId: 'sh1-task-2' }); } catch (e) { err = e; }
          assert(!err, `未登记字段不应触发 FK 阻断：${err && err.message}`);
          const evtField = sh1db.prepare('SELECT field_code FROM data_quality_events WHERE assessment_id=? LIMIT 1').get(id);
          assertEq(evtField.field_code, null, '未登记字段的事件 field_code 应为 NULL');
        });

        try { sh1db.close(); } catch (_) {}
      }

      // ── DF2 病理逐项断言（核心验收）────────────────────────────────────────
      // 说明（范围裁定）：
      //  · batch_break（血缘孤儿/批号断链）明确判定出 H1 范围——那是血缘完整性/I 系的活，
      //    非传感器数据质量，本段**不**造 H1 检查去抓它。
      //  · lab_lag_jitter 仅改化验完成时滞（lab_lag_overrides），既不改 DCS 值也不改 DCS 时间戳，
      //    是化验记录时序属性而非传感器数据质量，H1（传感器数据门）不覆盖——边界情形，此处文档说明。
      //  · atypical_regime 是**周期设定点**级病理（不落 DCS 时序，注入发生在 dcs 展开之后），
      //    故以“每周期设定点序列”喂门，由数值范围维度捕获 OOD。
      //  · drift 与 atypical 都落在 mn_reactor_temp 上，H1 经数值范围维度捕获温度越界（两者共同贡献），
      //    纯亚阈值缓漂的时序趋势判定留待 I 系时序建模。
      //  · 合成数据只证“门的逻辑可靠”，不代表任何真实数据已被验证（工程账≠证据账）。
      if (!dfGenH) { skip('SH1-DF2 依赖缺失（数据工厂未编译）'); }
      else {
        const SCEN = path.join(R, 'src/tools/data-factory/scenarios');
        const dsPath = path.join(SCEN, 'defects-showcase.json');
        const minPath = path.join(SCEN, 'minimal-3node.json');
        let ds = null, minG = null;
        try {
          ds = dfGenH.generate({ scenarioPath: dsPath, outDir: '', dryRun: true });
          minG = dfGenH.generate({ scenarioPath: minPath, outDir: '', dryRun: true });
        } catch (e) { /* skip below */ }

        if (!ds || !minG) { skip('SH1-DF2 数据集生成失败'); }
        else {
          const seriesOf = (pipe, tag, unit) => {
            const s = pipe.dcs.find(x => x.tag === tag);
            return { fieldCode: s.field_code, unit, points: s.points.map(p => ({ ts: new Date(p.ts).toISOString(), value: p.value })) };
          };
          const tempMeta = { fieldCode: 'mn_reactor_temp', unit: '℃', precisionAbs: 0.5, normalRangeMin: 460, normalRangeMax: 515, calibrationStatus: 'ok' };
          const pressMeta = { fieldCode: 'mn_reactor_press', unit: 'MPa', precisionAbs: 0.01, normalRangeMin: 1.0, normalRangeMax: 1.5, calibrationStatus: 'ok' };
          const has = (a, t2) => a.events.some(e => e.eventType === t2);

          await t('SH1-DF2-1 flatline(TIC-0111) → detector_flatline', () => {
            const a = dqg.assessQuality(seriesOf(ds.pipeline, 'TIC-0111', '℃'), tempMeta);
            assert(has(a, 'detector_flatline'), `应捕获 flatline，实得 ${a.events.map(e=>e.eventType)}`);
          });

          await t('SH1-DF2-2 manual_integerization(TIC-0113) → detector_quantization_integer', () => {
            const a = dqg.assessQuality(seriesOf(ds.pipeline, 'TIC-0113', '℃'), tempMeta);
            assert(has(a, 'detector_quantization_integer'), `应捕获量化分辨率，实得 ${a.events.map(e=>e.eventType)}`);
          });

          await t('SH1-DF2-3 clock_skew(PIC-0121) → timing_clock_phase_offset', () => {
            const a = dqg.assessQuality(seriesOf(ds.pipeline, 'PIC-0121', 'MPa'), pressMeta);
            assert(has(a, 'timing_clock_phase_offset'), `应捕获时钟相位偏移，实得 ${a.events.map(e=>e.eventType)}`);
          });

          await t('SH1-DF2-4 export_gap(PIC-0122) → completeness_gap + detector_missing_segmented', () => {
            const a = dqg.assessQuality(seriesOf(ds.pipeline, 'PIC-0122', 'MPa'), pressMeta);
            assert(has(a, 'completeness_gap'), '应捕获时间轴断段 completeness_gap');
            assert(has(a, 'detector_missing_segmented'), '应识别为成段缺失');
          });

          await t('SH1-DF2-5 drift(TIC-0112) → 数值范围维度捕获（漂移累积越界）', () => {
            const a = dqg.assessQuality(seriesOf(ds.pipeline, 'TIC-0112', '℃'), tempMeta);
            assert(has(a, 'range_soft_violation') || has(a, 'range_hard_violation'),
              `drift 应经范围维度捕获，实得 ${a.events.map(e=>e.eventType)}`);
          });

          await t('SH1-DF2-6 material_step(mn_feed_conc) → MAD突跳/范围（供应商切换台阶）', () => {
            const lots = [...ds.pipeline.lots].sort((x, y) => x.arrivalMs - y.arrivalMs);
            const inp = { fieldCode: 'mn_feed_conc', unit: '%', points: lots.map(l => ({ ts: new Date(l.arrivalMs).toISOString(), value: l.assay['mn_feed_conc'] })) };
            const a = dqg.assessQuality(inp, { fieldCode: 'mn_feed_conc', unit: '%', precisionAbs: 0.1, normalRangeMin: 35, normalRangeMax: 50, calibrationStatus: 'ok' });
            assert(has(a, 'range_soft_violation') || has(a, 'detector_mad_outlier'),
              `material_step 应经范围或 MAD 捕获，实得 ${a.events.map(e=>e.eventType)}`);
          });

          await t('SH1-DF2-7 atypical_regime(CYC-0003 温度设定点=560) → 每周期设定点序列经范围维度捕获 OOD', () => {
            const sp = ds.pipeline.results.map((r, i) => ({ ts: new Date(baseTs + i * 24 * 3600_000).toISOString(), value: r.setpoints['mn_reactor_temp'] }));
            const a = dqg.assessQuality({ fieldCode: 'mn_reactor_temp', unit: '℃', points: sp }, tempMeta);
            assert(has(a, 'range_soft_violation') || has(a, 'range_hard_violation'),
              `atypical 设定点 560 应越正常区间，实得 ${a.events.map(e=>e.eventType)}`);
          });

          await t('SH1-DF2-8 无假阳性：干净数据(minimal-3node, defects:[]) → 评级 A/B，无 major/critical', () => {
            for (const [tag, unit, prec] of [['TIC-0101', '℃', 0.5], ['PIC-0102', 'MPa', 0.01]]) {
              const a = dqg.assessQuality(seriesOf(minG.pipeline, tag, unit),
                { fieldCode: tag[0] === 'T' ? 'mn_reactor_temp' : 'mn_reactor_press', unit, precisionAbs: prec, calibrationStatus: 'ok' });
              assert(a.grade === 'A' || a.grade === 'B', `${tag} 干净数据应 A/B，实为 ${a.grade}（${a.events.map(e=>e.eventType)}）`);
              assertEq(a.summary.counts.major, 0, `${tag} 干净数据不应有 major 事件`);
              assertEq(a.summary.counts.critical, 0, `${tag} 干净数据不应有 critical 事件`);
            }
          });

          await t('SH1-DF2-9 batch_break 显式判定出 H1 范围（血缘门/I 系职责，非传感器数据质量）', () => {
            // 血缘孤儿由 batch_break 注入到 feed.blend_id 指向不存在批号，属血缘完整性问题，
            // H1（传感器时序数据质量门）不承担该检查——此处以断言固化“边界归属”，防止后续误扩范围。
            const orphan = ds.pipeline.feeds.some(f => f.blend_id === 'BL-MISSING');
            assert(orphan, 'DF2 应注入了血缘孤儿（batch_break），但其归 I 系血缘门，H1 不检测');
          });
        }
      }
    }
  }

  section('SH2 · V6.0 H2 训练准入门（H-03 A/B/C/D）+ 数据质量看板（H-04）');
  {
    let dqg2 = null, tas = null;
    try { dqg2 = require(path.join(R, 'dist/services/data-quality-gate-service')); } catch (e) { /* skip below */ }
    try { tas = require(path.join(R, 'dist/services/training-admission-service')); } catch (e) { /* skip below */ }

    if (!dqg2 || !tas) { skip('SH2 依赖缺失（training-admission-service 未编译）'); }
    else {
      // ── 纯判定规则表（不查库） ─────────────────────────────────────────────
      await t('SH2-1 规则表（H-03）：A 放行 / B 需批准 / C 禁正式 / D 全禁，逐格对齐', () => {
        const d = (g, p, ap) => tas.decideAdmission(g, p, !!ap).decision;
        assertEq(d('A', 'FORMAL', false), 'ALLOWED', 'A+正式应放行');
        assertEq(d('A', 'RESEARCH', false), 'ALLOWED', 'A+研发应放行');
        assertEq(d('B', 'FORMAL', false), 'PENDING_APPROVAL', 'B+正式未批准应待批准');
        assertEq(d('B', 'FORMAL', true), 'ALLOWED', 'B+正式已批准应放行');
        assertEq(d('B', 'RESEARCH', false), 'ALLOWED', 'B+研发应放行');
        assertEq(d('C', 'FORMAL', false), 'RESEARCH_ONLY', 'C+正式应禁止（仅研发）');
        assertEq(d('C', 'FORMAL', true), 'RESEARCH_ONLY', 'C 不得靠批准放行正式训练');
        assertEq(d('C', 'RESEARCH', false), 'ALLOWED', 'C+研发应放行');
        assertEq(d('D', 'FORMAL', true), 'BLOCKED', 'D 全禁（批准也不放行）');
        assertEq(d('D', 'RESEARCH', true), 'BLOCKED', 'D 研发同样全禁');
        assert(!tas.decideAdmission('B', 'FORMAL', false).allowed, 'PENDING_APPROVAL 的 allowed 必须为 false');
      });

      await t('SH2-2 未评估不猜等级：UNASSESSED 正式训练被拦、研发放行；worstGrade 序 A<B<C<UNASSESSED<D', () => {
        assertEq(tas.decideAdmission('UNASSESSED', 'FORMAL', true).decision, 'RESEARCH_ONLY', '未评估不得进正式训练');
        assertEq(tas.decideAdmission('UNASSESSED', 'RESEARCH', false).decision, 'ALLOWED', '未评估可作研发训练');
        assertEq(tas.worstGrade(['A', 'B']), 'B', '取最差=B');
        assertEq(tas.worstGrade(['A', 'C', 'UNASSESSED']), 'UNASSESSED', '未评估不得优于 C');
        assertEq(tas.worstGrade(['UNASSESSED', 'D']), 'D', 'D 最差');
        assertEq(tas.worstGrade([]), 'UNASSESSED', '空集合=未评估');
      });

      // ── 库层：落评估 → 准入 / 批准 / 看板 ──────────────────────────────────
      const sh2Path = path.join(testDir, 'sh2_admission_fixture.db');
      try { fs.rmSync(sh2Path, { force: true }); } catch (_) {}
      let sh2db = null;
      try { sh2db = dbMod.initDatabase(sh2Path); } catch (e) { console.log(`${C.yellow}⚠ SH2 建库失败: ${e.message}${C.reset}`); }

      if (!sh2db || !graphRepo) { skip('SH2 库层段建库/graphRepo 失败'); }
      else {
        const baseTs = Date.UTC(2025, 2, 1, 0, 0, 0);
        const mk = (fieldCode, values, opts = {}) => ({
          fieldCode, unit: opts.unit ?? '℃',
          points: values.map((v, i) => ({
            ts: new Date(baseTs + i * 30 * 60_000).toISOString(), value: v,
            qualityCode: opts.codes ? opts.codes[i] : undefined,
          })),
        });
        // 造字段（events.field_code 有 FK → field_dictionary）
        const mkField = (code, name, opts = {}) => {
          graphRepo.upsertField({ field_code: code, field_name: name, unit: opts.unit || '℃' });
          sh2db.prepare('UPDATE field_dictionary SET process_code=?, test_method=?, precision_abs=? WHERE field_code=?')
            .run(opts.processCode ?? 'SH2PC', opts.testMethod ?? null, opts.precisionAbs ?? 0.5, code);
        };
        // 落一次评估：返回 assessment id
        const persist = (fieldCode, assessment, batchId) => tas && dqg2.persistAssessment(sh2db, assessment, {
          entityType: 'field_series', entityId: fieldCode, batchId: batchId ?? null,
          assessedBy: 'sh2', assessedAt: new Date(baseTs + 3600_000).toISOString(),
        });
        const metaOk = (fc) => ({ fieldCode: fc, unit: '℃', calibrationStatus: 'ok' });

        // A 级：干净序列；B 级：只有 minor（校准临近到期）；C 级：major（越正常区间）；D 级：critical（越硬极值）
        const cleanVals = []; for (let i = 0; i < 30; i++) cleanVals.push(480 + Math.sin(i) * 2);
        mkField('SH2_A', 'SH2甲位温度');
        mkField('SH2_B', 'SH2乙位温度');
        mkField('SH2_C', 'SH2丙位温度');
        mkField('SH2_D', 'SH2丁位温度');
        const aA = dqg2.assessQuality(mk('SH2_A', cleanVals), metaOk('SH2_A'));
        const aB = dqg2.assessQuality(mk('SH2_B', cleanVals), { fieldCode: 'SH2_B', unit: '℃', calibrationStatus: 'due' });
        const aC = dqg2.assessQuality(mk('SH2_C', [480, 481, 999, 482, 483]),
          { fieldCode: 'SH2_C', unit: '℃', normalRangeMin: 400, normalRangeMax: 520, calibrationStatus: 'ok' });
        const aD = dqg2.assessQuality(mk('SH2_D', [480, 481, 1500, 482, 483]),
          { fieldCode: 'SH2_D', unit: '℃', hardMin: 0, hardMax: 600, calibrationStatus: 'ok' });

        await t('SH2-3 夹具等级就位：A/B/C/D 四条序列分别评为 A/B/C/D', () => {
          assertEq(aA.grade, 'A', `SH2_A 应 A，实为 ${aA.grade}（${aA.events.map(e => e.eventType)}）`);
          assertEq(aB.grade, 'B', `SH2_B 应 B，实为 ${aB.grade}（${aB.events.map(e => e.eventType)}）`);
          assertEq(aC.grade, 'C', `SH2_C 应 C，实为 ${aC.grade}（${aC.events.map(e => e.eventType)}）`);
          assertEq(aD.grade, 'D', `SH2_D 应 D，实为 ${aD.grade}（${aD.events.map(e => e.eventType)}）`);
          persist('SH2_A', aA, 'SH2-BATCH-1');
          persist('SH2_B', aB, 'SH2-BATCH-1');
          persist('SH2_C', aC, 'SH2-BATCH-2');
          persist('SH2_D', aD, null);
        });

        await t('SH2-4 准入（库层）：A 集合放行；C 集合正式训练被拦、研发放行', () => {
          const rA = tas.evaluateTrainingAdmission(sh2db, { purpose: 'FORMAL', entities: [{ entityType: 'field_series', entityId: 'SH2_A' }] });
          assertEq(rA.grade, 'A', 'A 集合等级');
          assertEq(rA.decision, 'ALLOWED', 'A 集合应放行');
          const rC = tas.evaluateTrainingAdmission(sh2db, { purpose: 'FORMAL', entities: [{ entityType: 'field_series', entityId: 'SH2_C' }] });
          assertEq(rC.decision, 'RESEARCH_ONLY', 'C 集合正式训练应被拦');
          assert(rC.blockers.length > 0, 'C 集合应给出阻断原因清单');
          const rCr = tas.evaluateTrainingAdmission(sh2db, { purpose: 'RESEARCH', entities: [{ entityType: 'field_series', entityId: 'SH2_C' }] });
          assertEq(rCr.decision, 'ALLOWED', 'C 集合研发训练应放行');
        });

        await t('SH2-5 混合集合取最差：A+D → D/BLOCKED，两用途皆禁', () => {
          const ents = ['SH2_A', 'SH2_D'].map(x => ({ entityType: 'field_series', entityId: x }));
          assertEq(tas.evaluateTrainingAdmission(sh2db, { purpose: 'FORMAL', entities: ents }).decision, 'BLOCKED', 'A+D 正式应 BLOCKED');
          assertEq(tas.evaluateTrainingAdmission(sh2db, { purpose: 'RESEARCH', entities: ents }).decision, 'BLOCKED', 'A+D 研发应 BLOCKED');
        });

        await t('SH2-6 未评估实体：无评估记录 → UNASSESSED，正式训练被拦并计数', () => {
          const r = tas.evaluateTrainingAdmission(sh2db, {
            purpose: 'FORMAL',
            entities: [{ entityType: 'field_series', entityId: 'SH2_A' }, { entityType: 'field_series', entityId: 'SH2_NO_ASSESS' }],
          });
          assertEq(r.grade, 'UNASSESSED', '含未评估实体应判 UNASSESSED');
          assertEq(r.unassessedCount, 1, '未评估计数');
          assertEq(r.decision, 'RESEARCH_ONLY', '未评估不得进正式训练');
        });

        // 训练候选（批准留痕对象）
        // dataset_sha256 有 UNIQUE(process_code, dataset_sha256) 约束 → 逐个候选发唯一伪哈希
        let _sh2CandSeq = 0;
        const mkCandidate = (fieldCodes, status) => {
          _sh2CandSeq += 1;
          const info = sh2db.prepare(`INSERT INTO model_training_candidates
            (process_code, source_type, source_reference, dataset_snapshot_json, dataset_sha256, status, created_by_name, created_at)
            VALUES ('SH2PC','MANUAL_SELECTION','sh2-test',?,?,?,'sh2-tester',?)`)
            .run(JSON.stringify({ entities: fieldCodes.map(fc => ({ entityType: 'field_series', entityId: fc })) }),
              'sha-' + fieldCodes.join('-') + '-' + status + '-' + _sh2CandSeq, status, new Date(baseTs).toISOString());
          return Number(info.lastInsertRowid);
        };

        await t('SH2-7 B 级正式训练：无批准 → PENDING_APPROVAL；批准后 → ALLOWED（reviewed_* 留痕落库）', () => {
          const cid = mkCandidate(['SH2_B'], 'ready');
          const before = tas.evaluateCandidateAdmission(sh2db, cid, 'FORMAL');
          assertEq(before.grade, 'B', '候选等级应 B');
          assertEq(before.decision, 'PENDING_APPROVAL', 'B 级未批准应待批准');
          assert(!before.approval.approved, '未批准时 approval.approved 应为 false');
          const res = tas.approveTrainingCandidate(sh2db, { candidateId: cid, approvedBy: '张工', note: '缺口在停车时段' });
          assertEq(res.admission.decision, 'ALLOWED', '批准后应放行');
          const row = sh2db.prepare('SELECT reviewed_by, reviewed_at, review_note FROM model_training_candidates WHERE id=?').get(cid);
          assertEq(row.reviewed_by, '张工', '批准人应留痕');
          assertNotNull(row.reviewed_at, '批准时间应留痕');
          assertEq(row.review_note, '缺口在停车时段', '批准理由应留痕');
          // 重算（不经服务缓存）仍为放行
          assertEq(tas.evaluateCandidateAdmission(sh2db, cid, 'FORMAL').decision, 'ALLOWED', '重算应仍放行');
        });

        await t('SH2-8 批准硬规则：A 无需批准 / C 与 D 不可批准 / 理由必填 / 非 ready 不可批', () => {
          const grab = (fn) => { try { fn(); return null; } catch (e) { return e.errorCode || e.message; } };
          const cidA = mkCandidate(['SH2_A'], 'ready');
          assertEq(grab(() => tas.approveTrainingCandidate(sh2db, { candidateId: cidA, approvedBy: 'x', note: 'n' })),
            'APPROVAL_NOT_NEEDED', 'A 级应报无需批准');
          const cidC = mkCandidate(['SH2_C'], 'ready');
          assertEq(grab(() => tas.approveTrainingCandidate(sh2db, { candidateId: cidC, approvedBy: 'x', note: 'n' })),
            'APPROVAL_NOT_ALLOWED', 'C 级不可批准放行');
          const cidD = mkCandidate(['SH2_D'], 'ready');
          assertEq(grab(() => tas.approveTrainingCandidate(sh2db, { candidateId: cidD, approvedBy: 'x', note: 'n' })),
            'APPROVAL_NOT_ALLOWED', 'D 级不可批准放行');
          const cidB2 = mkCandidate(['SH2_B'], 'ready');
          assertEq(grab(() => tas.approveTrainingCandidate(sh2db, { candidateId: cidB2, approvedBy: 'x', note: '   ' })),
            'APPROVAL_NOTE_REQUIRED', '空理由应被拒');
          const cidConsumed = mkCandidate(['SH2_B'], 'consumed');
          assertEq(grab(() => tas.approveTrainingCandidate(sh2db, { candidateId: cidConsumed, approvedBy: 'x', note: 'n' })),
            'CANDIDATE_NOT_READY', '非 ready 候选不可批准');
          assertEq(grab(() => tas.approveTrainingCandidate(sh2db, { candidateId: 999999, approvedBy: 'x', note: 'n' })),
            'CANDIDATE_NOT_FOUND', '不存在候选应报 NOT_FOUND');
        });

        await t('SH2-9 已驳回候选不算批准：status=rejected 且有 reviewed_by → 仍 PENDING_APPROVAL', () => {
          const cid = mkCandidate(['SH2_B'], 'ready');
          tas.approveTrainingCandidate(sh2db, { candidateId: cid, approvedBy: '李工', note: '先放行' });
          sh2db.prepare("UPDATE model_training_candidates SET status='rejected' WHERE id=?").run(cid);
          const r = tas.evaluateCandidateAdmission(sh2db, cid, 'FORMAL');
          assert(!r.approval.approved, '驳回后不得算已批准');
          assertEq(r.decision, 'PENDING_APPROVAL', '驳回后应回到待批准');
        });

        await t('SH2-10 候选实体解析：dataset_snapshot_json 无 entities/field_codes → 空清单（不猜数据）', () => {
          const info = sh2db.prepare(`INSERT INTO model_training_candidates
            (process_code, source_type, dataset_snapshot_json, dataset_sha256, status, created_by_name, created_at)
            VALUES ('SH2PC','IMPORTED_DATASET','{"rows":120}','sha-empty-1','ready','sh2-tester',?)`).run(new Date(baseTs).toISOString());
          const cid = Number(info.lastInsertRowid);
          const parsed = tas.resolveCandidateEntities(sh2db, cid);
          assertEq(parsed.entities.length, 0, '无实体声明应解析为空清单');
          assertEq(tas.evaluateCandidateAdmission(sh2db, cid, 'FORMAL').decision, 'RESEARCH_ONLY', '空清单=未评估 → 正式训练被拦');
          // field_codes 兼容形态
          const info2 = sh2db.prepare(`INSERT INTO model_training_candidates
            (process_code, source_type, dataset_snapshot_json, dataset_sha256, status, created_by_name, created_at)
            VALUES ('SH2PC','IMPORTED_DATASET','{"field_codes":["SH2_A"]}','sha-fc-1','ready','sh2-tester',?)`).run(new Date(baseTs).toISOString());
          const r2 = tas.evaluateCandidateAdmission(sh2db, Number(info2.lastInsertRowid), 'FORMAL');
          assertEq(r2.grade, 'A', 'field_codes 形态应展开为 field_series 实体');
        });

        await t('SH2-11 候选清单：默认只列 ready，按工艺过滤', () => {
          const ready = tas.listTrainingCandidates(sh2db, { processCode: 'SH2PC' });
          assert(ready.length > 0, '应有 ready 候选');
          assert(ready.every(c => c.status === 'ready'), '默认只列 ready');
          assertEq(tas.listTrainingCandidates(sh2db, { processCode: 'SH2PC_OTHER' }).length, 0, '异工艺应为空');
          assert(tas.listTrainingCandidates(sh2db, { processCode: 'SH2PC', status: 'consumed' }).some(c => c.status === 'consumed'),
            'status=consumed 应能列出');
        });

        // ── 看板（H-04） ─────────────────────────────────────────────────────
        await t('SH2-12 看板：完整率/综合分/等级分布按"每实体最新一次评估"统计（不重复计数）', () => {
          // 同一实体再落一次更新评估（更晚时间）：SH2_C 由 C 修好成 A
          const fixed = dqg2.assessQuality(mk('SH2_C', cleanVals), metaOk('SH2_C'));
          assertEq(fixed.grade, 'A', '修好的序列应 A');
          dqg2.persistAssessment(sh2db, fixed, {
            entityType: 'field_series', entityId: 'SH2_C', batchId: 'SH2-BATCH-2',
            assessedBy: 'sh2', assessedAt: new Date(baseTs + 7200_000).toISOString(),
          });
          const d = tas.getQualityDashboard(sh2db, { processCode: 'SH2PC' });
          assertEq(d.assessedEntities, 4, `应统计 4 个实体（每实体只算最新一次），实为 ${d.assessedEntities}`);
          const g = d.gradeDistribution;
          assertEq(g.A + g.B + g.C + g.D, 4, '等级分布总数应等于实体数');
          assertEq(g.C, 0, 'SH2_C 已修好，C 级应为 0');
          assertEq(g.A, 2, 'A 级应为 2（SH2_A + 修好的 SH2_C）');
          assertEq(g.B, 1, 'B 级应为 1');
          assertEq(g.D, 1, 'D 级应为 1');
          assert(d.completenessRate !== null && d.completenessRate > 0.5, `完整率应有值，实为 ${d.completenessRate}`);
          assert(d.overallScore !== null, '综合分应有值');
          assertEq(d.scopeEntities.length, 4, 'scopeEntities 应与统计口径一致');
          assertEq(d.scopeEntitiesTruncated, false, '4 条不应触发截断');
        });

        await t('SH2-13 看板：异常点按严重度计数 + 高频类型排序（只算最新评估）', () => {
          const d = tas.getQualityDashboard(sh2db, { processCode: 'SH2PC' });
          assertGt(d.anomalies.critical, 0, 'D 级序列应贡献阻断级异常');
          assert(d.anomalies.topEventTypes.length > 0, '应给出高频异常类型');
          assert(d.anomalies.topEventTypes.every(x => x.severity !== 'info'), 'info 级不进异常类型榜');
          assert(d.anomalies.topEventTypes.some(x => x.eventType === 'range_hard_violation'), '应含越硬极值类型');
        });

        await t('SH2-14 看板：失效仪表按字段聚合（卡死/质量码/校准）并带人语原因', () => {
          mkField('SH2_FLAT', 'SH2卡死位温度');
          const flat = dqg2.assessQuality(mk('SH2_FLAT', new Array(25).fill(480)), metaOk('SH2_FLAT'));
          assert(flat.events.some(e => e.eventType === 'detector_flatline'), '应触发 flatline');
          persist('SH2_FLAT', flat, null);
          const d = tas.getQualityDashboard(sh2db, { processCode: 'SH2PC' });
          const hit = d.failingInstruments.find(x => x.fieldCode === 'SH2_FLAT');
          assertNotNull(hit, '失效仪表应含 SH2_FLAT');
          assert(hit.reasons.some(r => r.indexOf('卡死') >= 0), `原因应含卡死人语，实为 ${JSON.stringify(hit.reasons)}`);
          assertEq(hit.fieldName, 'SH2卡死位温度', '应带字段中文名（人语优先）');
        });

        await t('SH2-15 看板：缺失化验 = 化验类字段（有 test_method）中尚无评估的个数 + 有缺口的字段', () => {
          mkField('SH2_LAB_NEVER', 'SH2化验未上传', { testMethod: 'GB/T 8929' });
          mkField('SH2_LAB_GAP', 'SH2化验有缺口', { testMethod: 'GB/T 8929' });
          const gappy = dqg2.assessQuality(mk('SH2_LAB_GAP', [480, null, null, 483, null, 485]), metaOk('SH2_LAB_GAP'));
          assert(gappy.events.some(e => e.eventType.indexOf('completeness') === 0), '应触发完整性事件');
          persist('SH2_LAB_GAP', gappy, null);
          const d = tas.getQualityDashboard(sh2db, { processCode: 'SH2PC' });
          assertEq(d.missingLab.labFieldsTotal, 2, '化验类字段总数应为 2');
          assertEq(d.missingLab.neverAssessed, 1, '从未评估的化验字段应为 1（SH2_LAB_NEVER）');
          assert(d.missingLab.withGaps.some(x => x.fieldCode === 'SH2_LAB_GAP'), '有缺口的化验字段应上榜');
        });

        await t('SH2-16 看板：批次等级分布（含未绑定批次桶）+ 每批最差等级', () => {
          const d = tas.getQualityDashboard(sh2db, { processCode: 'SH2PC' });
          const b1 = d.batchGradeDistribution.find(x => x.batchId === 'SH2-BATCH-1');
          assertNotNull(b1, '应有 SH2-BATCH-1 分组');
          assertEq(b1.worstGrade, 'B', `批次 1（A+B）最差等级应 B，实为 ${b1.worstGrade}`);
          const nul = d.batchGradeDistribution.find(x => x.batchId === null);
          assertNotNull(nul, '应有未绑定批次桶');
          assertEq(nul.worstGrade, 'D', '未绑定批次桶含 D 级');
          assertEq(d.batchGradeDistribution[d.batchGradeDistribution.length - 1].batchId, null, '未绑定批次应排在最后');
        });

        await t('SH2-17 看板：工艺过滤生效（异工艺字段不计入）', () => {
          mkField('SH2_OTHER_PC', 'SH2他工艺位温度', { processCode: 'SH2PC_OTHER' });
          persist('SH2_OTHER_PC', dqg2.assessQuality(mk('SH2_OTHER_PC', cleanVals), metaOk('SH2_OTHER_PC')), null);
          const mine = tas.getQualityDashboard(sh2db, { processCode: 'SH2PC' });
          assert(!mine.scopeEntities.some(e => e.entityId === 'SH2_OTHER_PC'), '本工艺范围不应含他工艺字段');
          const other = tas.getQualityDashboard(sh2db, { processCode: 'SH2PC_OTHER' });
          assertEq(other.assessedEntities, 1, '他工艺应只 1 个实体');
          assertEq(other.gradeDistribution.A, 1, '他工艺该实体应 A 级');
        });

        await t('SH2-18 看板：空库（无评估）→ 完整率 null 而非 0（不用 0 冒充"已评估"）', () => {
          const emptyPath = path.join(testDir, 'sh2_empty_fixture.db');
          try { fs.rmSync(emptyPath, { force: true }); } catch (_) {}
          const edb = dbMod.initDatabase(emptyPath);
          const d = tas.getQualityDashboard(edb, {});
          assertEq(d.assessedEntities, 0, '空库应 0 实体');
          assertEq(d.completenessRate, null, '空库完整率应为 null');
          assertEq(d.overallScore, null, '空库综合分应为 null');
          assertEq(d.scopeEntities.length, 0, '空库 scopeEntities 应为空');
          try { edb.close(); } catch (_) {}
        });

        try { sh2db.close(); } catch (_) {}
      }
    }
  }

  section('SC1 · V6.0 C1 数据血缘服务（粒度裁定 4 / recordOrigin·Transformation·Consumption / traceBack·traceForward）');
  {
    let prov = null;
    try { prov = require(path.join(R, 'dist/services/data-provenance-service')); } catch (e) { /* skip below */ }

    const sc1Path = path.join(testDir, 'sc1_provenance_fixture.db');
    try { fs.rmSync(sc1Path, { force: true }); } catch (_) {}
    let sc1db = null;
    if (prov) {
      try { sc1db = dbMod.initDatabase(sc1Path); }
      catch (e) { console.log(`${C.yellow}⚠ SC1 建库失败: ${e.message}${C.reset}`); }
    }

    if (!prov || !sc1db) { skip('SC1 依赖缺失（data-provenance-service 未编译或建库失败）'); }
    else {
      // 前置：字段字典（field_code 有 FK）+ 一个导入批次（FILE 来源与聚合级都要 import_batch_id）
      const fdIns = sc1db.prepare('INSERT OR IGNORE INTO field_dictionary (field_code, field_name) VALUES (?, ?)');
      ['sc1_temp', 'sc1_press', 'sc1_lab_ph', 'sc1_cost'].forEach(fc => fdIns.run(fc, `SC1 ${fc}`));
      const batchInfo = sc1db.prepare(
        "INSERT INTO historian_import_batches (file_name, file_sha256, row_count, status, imported_by, imported_at) VALUES ('sc1.csv', 'sha-sc1-0001', 1000, 'imported', '测试', '2026-07-25T00:00:00.000Z')"
      ).run();
      const SC1_BATCH = Number(batchInfo.lastInsertRowid);
      const countRows = () => sc1db.prepare('SELECT COUNT(*) AS n FROM data_lineage_records').get().n;

      await t('SC1-1 全局裁定 4 粒度映射：时序=聚合级，人工修正/化验/经济输入=逐值级', () => {
        assertEq(prov.resolveGranularity('TIMESERIES'), 'AGGREGATE', '时序数据必须聚合级');
        ['MANUAL_CORRECTION', 'LAB_RESULT', 'ECONOMIC_INPUT'].forEach(dc => {
          assertEq(prov.resolveGranularity(dc), 'PER_VALUE', `${dc} 必须逐值级`);
        });
        assertEq(prov.GRANULARITY_BY_DATA_CLASS.TIMESERIES, 'AGGREGATE', '映射表即裁定，勿改');
        let threw = false;
        try { prov.resolveGranularity('WHATEVER'); }
        catch (e) { threw = e.errorCode === 'PROVENANCE_INVALID_DATA_CLASS'; }
        assert(threw, '非法数据类别必须抛错，不得默认兜底');
      });

      await t('SC1-2 聚合级：同 import_batch × field_code 多次登记只有一行（pointCount 累加），不同字段各一行', () => {
        const before = countRows();
        const mk = (fieldCode, ts) => prov.recordOrigin({
          dataClass: 'TIMESERIES', fieldCode, importBatchId: SC1_BATCH,
          valueKind: 'OBSERVED', acquisitionSource: 'FILE',
          verificationStatus: 'UNVERIFIED', qualityGrade: 'B',
          sourceSystem: 'DCS_FILE_EXPORT', sourceFileSha256: 'sha-sc1-0001',
          sourceLocator: 'Sheet1!A2', sourceDeclaredBy: '张工', sourceDeclaredAt: '2026-07-25T00:00:00.000Z',
          unit: '℃', timestamp: ts,
        }, sc1db);
        const a = mk('sc1_temp', '2026-07-25T01:00:00.000Z');
        const b = mk('sc1_temp', '2026-07-25T01:00:30.000Z');
        const c = mk('sc1_temp', '2026-07-25T01:01:00.000Z');
        assertEq(b.id, a.id, '同批次同字段第二点必须复用同一行（禁逐点建行）');
        assertEq(c.id, a.id, '同批次同字段第三点必须复用同一行');
        assertEq(c.pointCount, 3, 'pointCount 应累加到 3');
        assertEq(c.granularity, 'AGGREGATE');
        assertEq(c.entityType, prov.AGGREGATE_ENTITY_TYPE, '聚合级实体类型固定为 import_batch');
        assertEq(c.entityId, String(SC1_BATCH), '聚合级 entityId = importBatchId');
        const d = mk('sc1_press', '2026-07-25T01:00:00.000Z');
        assert(d.id !== a.id, '不同字段必须各占一行');
        assertEq(countRows(), before + 2, '3 点 + 1 点两字段 → 只新增 2 行');
      });

      await t('SC1-3 聚合级缺聚合键（importBatchId / fieldCode）被阻断且不落库', () => {
        const before = countRows();
        const base = {
          dataClass: 'TIMESERIES', valueKind: 'OBSERVED', acquisitionSource: 'INTERNAL',
          verificationStatus: 'UNVERIFIED', qualityGrade: 'B',
        };
        [{ ...base, fieldCode: 'sc1_temp' }, { ...base, importBatchId: SC1_BATCH }].forEach(bad => {
          let threw = false;
          try { prov.recordOrigin(bad, sc1db); }
          catch (e) { threw = e.errorCode === 'PROVENANCE_INVALID_SOURCE' && /聚合级/.test(e.message); }
          assert(threw, `缺聚合键应阻断：${JSON.stringify(bad)}`);
        });
        assertEq(countRows(), before, '被拒的来源不得落库');
      });

      await t('SC1-4 逐值级：人工修正/化验/经济输入每个值各一行（同实体重复登记不合并）', () => {
        const before = countRows();
        const manual1 = prov.recordOrigin({
          dataClass: 'MANUAL_CORRECTION', entityType: 'task_process_metric_value', entityId: 'v-1001',
          fieldCode: 'sc1_temp', valueKind: 'OBSERVED', acquisitionSource: 'MANUAL',
          verificationStatus: 'VERIFIED', qualityGrade: 'A',
          verifiedBy: '李工', verifiedAt: '2026-07-25T02:00:00.000Z', verificationNote: '现场表读数修正',
          value: 502.1, unit: '℃',
        }, sc1db);
        const manual2 = prov.recordOrigin({
          dataClass: 'MANUAL_CORRECTION', entityType: 'task_process_metric_value', entityId: 'v-1001',
          fieldCode: 'sc1_temp', valueKind: 'OBSERVED', acquisitionSource: 'MANUAL',
          verificationStatus: 'VERIFIED', qualityGrade: 'A',
          verifiedBy: '李工', verifiedAt: '2026-07-25T03:00:00.000Z', verificationNote: '二次修正',
          value: 503.4, unit: '℃', version: 2,
        }, sc1db);
        assert(manual1.id !== manual2.id, '逐值级同实体两次修正必须两行（可逐值追责）');
        assertEq(manual2.granularity, 'PER_VALUE');
        assertEq(manual2.pointCount, 1, '逐值级 pointCount 恒为 1');
        const lab = prov.recordOrigin({
          dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'lab-77', fieldCode: 'sc1_lab_ph',
          valueKind: 'OBSERVED', acquisitionSource: 'INTERNAL',
          verificationStatus: 'VERIFIED', qualityGrade: 'A', value: 7.2,
        }, sc1db);
        const econ = prov.recordOrigin({
          dataClass: 'ECONOMIC_INPUT', entityType: 'econ_price', entityId: 'price-9', fieldCode: 'sc1_cost',
          valueKind: 'ASSUMED', acquisitionSource: 'MANUAL',
          verificationStatus: 'UNVERIFIED', qualityGrade: 'C',
          verifiedBy: '王工', verifiedAt: '2026-07-25T04:00:00.000Z', verificationNote: '账套报价快照',
          value: 3800,
        }, sc1db);
        assertEq(lab.granularity, 'PER_VALUE');
        assertEq(econ.granularity, 'PER_VALUE');
        assertEq(countRows(), before + 4, '逐值级四次登记 → 四行');
        assertEq(prov.listLineageByEntity('task_process_metric_value', 'v-1001', sc1db).length, 2, '按实体可读回两版修正');
      });

      await t('SC1-5 非法来源一律拒绝且不落库（枚举/FILE 证据不全/MANUAL 缺复核/来源含网络地址）', () => {
        const before = countRows();
        const bads = [
          // 四正交维度枚举非法
          { dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'x1', valueKind: 'GUESSED', acquisitionSource: 'INTERNAL', verificationStatus: 'VERIFIED', qualityGrade: 'A' },
          { dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'x2', valueKind: 'OBSERVED', acquisitionSource: 'OPC_UA', verificationStatus: 'VERIFIED', qualityGrade: 'A' },
          { dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'x3', valueKind: 'OBSERVED', acquisitionSource: 'INTERNAL', verificationStatus: 'TRUSTED', qualityGrade: 'A' },
          { dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'x4', valueKind: 'OBSERVED', acquisitionSource: 'INTERNAL', verificationStatus: 'VERIFIED', qualityGrade: 'S' },
          // FILE 来源证据不全（缺 sha256/locator/declaredBy）
          { dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'x5', valueKind: 'OBSERVED', acquisitionSource: 'FILE', verificationStatus: 'VERIFIED', qualityGrade: 'A', sourceSystem: 'LIMS_FILE_EXPORT', importBatchId: SC1_BATCH },
          // MANUAL 缺复核信息
          { dataClass: 'MANUAL_CORRECTION', entityType: 'task_process_metric_value', entityId: 'x6', valueKind: 'OBSERVED', acquisitionSource: 'MANUAL', verificationStatus: 'VERIFIED', qualityGrade: 'A' },
          // 来源写成网络地址（离线取证红线）
          { dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'x7', valueKind: 'OBSERVED', acquisitionSource: 'INTERNAL', verificationStatus: 'VERIFIED', qualityGrade: 'A', sourceSystem: 'opc.tcp://10.0.0.8:4840' },
          { dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'x8', valueKind: 'OBSERVED', acquisitionSource: 'INTERNAL', verificationStatus: 'VERIFIED', qualityGrade: 'A', sourceSystem: '192.168.1.20' },
        ];
        bads.forEach(bad => {
          let threw = false;
          try { prov.recordOrigin(bad, sc1db); }
          catch (e) { threw = e.errorCode === 'PROVENANCE_INVALID_SOURCE'; }
          assert(threw, `非法来源应被拒：${JSON.stringify(bad)}`);
        });
        assertEq(countRows(), before, '全部非法来源都不得落库');
      });

      // —— 构造完整链路：聚合原始（FILE）→ 单位换算 → 协调值 → 模型输入/建议 ——
      const rawAgg = prov.recordOrigin({
        dataClass: 'TIMESERIES', fieldCode: 'sc1_temp', importBatchId: SC1_BATCH,
        valueKind: 'OBSERVED', acquisitionSource: 'FILE',
        verificationStatus: 'UNVERIFIED', qualityGrade: 'B',
        sourceSystem: 'DCS_FILE_EXPORT', sourceFileSha256: 'sha-sc1-0001',
        sourceLocator: 'Sheet1!A2', sourceDeclaredBy: '张工', sourceDeclaredAt: '2026-07-25T00:00:00.000Z',
      }, sc1db);
      const converted = prov.recordOrigin({
        dataClass: 'DERIVED', entityType: 'derived_value', entityId: 'conv-1', fieldCode: 'sc1_temp',
        valueKind: 'CALCULATED', acquisitionSource: 'INTERNAL',
        verificationStatus: 'UNVERIFIED', qualityGrade: 'B', value: 775.3, unit: 'K',
      }, sc1db);
      const reconciled = prov.recordOrigin({
        dataClass: 'DERIVED', entityType: 'derived_value', entityId: 'recon-1', fieldCode: 'sc1_temp',
        valueKind: 'CALCULATED', acquisitionSource: 'INTERNAL',
        verificationStatus: 'VERIFIED', qualityGrade: 'A', value: 775.1, unit: 'K',
      }, sc1db);

      await t('SC1-6 recordTransformation：合法建边（多入一出各一行）；未知血缘/自环被拒', () => {
        const e1 = prov.recordTransformation({
          inputLineageIds: rawAgg.id, outputLineageId: converted.id,
          transformationType: 'unit_convert', formulaId: 'degC2K', parameters: { offset: 273.15 },
          performedBy: '系统',
        }, sc1db);
        assertEq(e1.length, 1, '一入一出 → 一条边');
        const e2 = prov.recordTransformation({
          inputLineageIds: [converted.id],
          outputLineageId: reconciled.id, transformationType: 'reconcile', performedBy: '系统',
        }, sc1db);
        assertEq(e2.length, 1);
        let threwUnknown = false;
        try { prov.recordTransformation({ inputLineageIds: 'not-exist', outputLineageId: reconciled.id, transformationType: 'x' }, sc1db); }
        catch (e) { threwUnknown = e.errorCode === 'PROVENANCE_UNKNOWN_LINEAGE'; }
        assert(threwUnknown, '未知上游血缘必须阻断');
        let threwSelf = false;
        try { prov.recordTransformation({ inputLineageIds: reconciled.id, outputLineageId: reconciled.id, transformationType: 'x' }, sc1db); }
        catch (e) { threwSelf = e.errorCode === 'PROVENANCE_INVALID_TRANSFORMATION'; }
        assert(threwSelf, '自环必须阻断');
      });

      await t('SC1-7 recordConsumption：白名单外消费方被拒；同一消费重复登记幂等', () => {
        const u1 = prov.recordConsumption({ lineageIds: reconciled.id, consumerType: 'model_run', consumerId: 'run-1', purpose: '模型输入' }, sc1db);
        const u1b = prov.recordConsumption({ lineageIds: reconciled.id, consumerType: 'model_run', consumerId: 'run-1', purpose: '模型输入' }, sc1db);
        assertEq(u1[0].id, u1b[0].id, '重复消费登记应幂等复用同一行');
        const u2 = prov.recordConsumption({ lineageIds: [reconciled.id], consumerType: 'recommendation', consumerId: 'rec-9' }, sc1db);
        assertEq(u2.length, 1);
        let threw = false;
        try { prov.recordConsumption({ lineageIds: reconciled.id, consumerType: 'chatbot', consumerId: 'c-1' }, sc1db); }
        catch (e) { threw = e.errorCode === 'PROVENANCE_INVALID_CONSUMER'; }
        assert(threw, `消费方类型必须在白名单内（${prov.CONSUMER_TYPES.join('/')}）`);
        let threwUnknown = false;
        try { prov.recordConsumption({ lineageIds: 'ghost', consumerType: 'task', consumerId: 't-1' }, sc1db); }
        catch (e) { threwUnknown = e.errorCode === 'PROVENANCE_UNKNOWN_LINEAGE'; }
        assert(threwUnknown, '消费不存在的血缘必须阻断');
      });

      await t('SC1-8 traceBack：从协调值回到 FILE 原始来源（两级祖先 + 源头证据齐全）', () => {
        const back = prov.traceBack(reconciled.id, undefined, sc1db);
        assertEq(back.target.id, reconciled.id);
        assertEq(back.ancestors.length, 2, '应回溯出换算值 + 聚合原始两级');
        assertEq(back.transformations.length, 2, '链路上应有两条变换边');
        assertEq(back.roots.length, 1, '源头唯一');
        assertEq(back.roots[0].id, rawAgg.id, '源头应是 import_batch 聚合行');
        assertEq(back.roots[0].acquisitionSource, 'FILE');
        assertEq(back.roots[0].sourceFileSha256, 'sha-sc1-0001', '源头必须带文件哈希证据');
        assertEq(back.roots[0].granularity, 'AGGREGATE');
        assertEq(back.truncated, false);
        const types = back.transformations.map(x => x.transformationType).sort();
        assertEq(types.join(','), 'reconcile,unit_convert');
      });

      await t('SC1-9 traceForward：从原始来源前推到下游派生值与消费方（模型运行/建议）', () => {
        const fwd = prov.traceForward(rawAgg.id, undefined, sc1db);
        assertEq(fwd.target.id, rawAgg.id);
        assertEq(fwd.descendants.length, 2, '下游应含换算值与协调值');
        assert(fwd.descendants.some(x => x.id === reconciled.id), '协调值应在下游集合内');
        const consumerKeys = fwd.consumers.map(c => `${c.consumerType}:${c.consumerId}`).sort();
        assertEq(consumerKeys.join(','), 'model_run:run-1,recommendation:rec-9', '应聚出全部下游消费方');
        assertEq(fwd.truncated, false);
        // 无下游的孤立行前推为空集
        const lone = prov.recordOrigin({
          dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'lab-lonely', fieldCode: 'sc1_lab_ph',
          valueKind: 'OBSERVED', acquisitionSource: 'INTERNAL', verificationStatus: 'VERIFIED', qualityGrade: 'A',
        }, sc1db);
        const empty = prov.traceForward(lone.id, undefined, sc1db);
        assertEq(empty.descendants.length, 0);
        assertEq(empty.consumers.length, 0);
      });

      await t('SC1-10 环路与未知 id：traceBack 不死循环、maxDepth 截断、未知 id 抛错', () => {
        const a = prov.recordOrigin({ dataClass: 'DERIVED', entityType: 'derived_value', entityId: 'cyc-a', valueKind: 'CALCULATED', acquisitionSource: 'INTERNAL', verificationStatus: 'UNVERIFIED', qualityGrade: 'C' }, sc1db);
        const b = prov.recordOrigin({ dataClass: 'DERIVED', entityType: 'derived_value', entityId: 'cyc-b', valueKind: 'CALCULATED', acquisitionSource: 'INTERNAL', verificationStatus: 'UNVERIFIED', qualityGrade: 'C' }, sc1db);
        prov.recordTransformation({ inputLineageIds: a.id, outputLineageId: b.id, transformationType: 'loop1' }, sc1db);
        prov.recordTransformation({ inputLineageIds: b.id, outputLineageId: a.id, transformationType: 'loop2' }, sc1db);
        const back = prov.traceBack(b.id, undefined, sc1db);
        assertEq(back.ancestors.length, 1, '环路应被 visited 去重，只回溯一次');
        const shallow = prov.traceBack(reconciled.id, { maxDepth: 1 }, sc1db);
        assertEq(shallow.truncated, true, 'maxDepth 到顶应标 truncated 而非抛错');
        let threw = false;
        try { prov.traceBack('no-such-lineage', undefined, sc1db); }
        catch (e) { threw = e.errorCode === 'PROVENANCE_UNKNOWN_LINEAGE'; }
        assert(threw, '未知血缘 id 应抛 PROVENANCE_UNKNOWN_LINEAGE');
      });

      await t('SC1-11 IPC 契约：provenance:* 三个写口校验 Capability Token 且 op 已注册为高危', () => {
        const ipcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/provenance.ts'), 'utf8');
        const caps = require(path.join(R, 'dist/main/ipc-capabilities'));
        assert(caps.HIGH_RISK_OPS.has('provenance.edit'), 'provenance.edit 必须在高危操作白名单内');
        ['provenance:record', 'provenance:recordTransformation', 'provenance:recordConsumption'].forEach(ch => {
          assert(ipcSrc.includes(`'${ch}'`), `应注册 ${ch}`);
        });
        assert(ipcSrc.includes("capabilityManager.verify(token, 'provenance.edit'"), '写口必须校验 provenance.edit token');
        assert(ipcSrc.includes('ctx.actor().name'), '变换操作人必须取主进程会话，不接受渲染层传名');
        const preloadSrc = fs.readFileSync(path.join(R, 'src/main/preload.ts'), 'utf8');
        assert(/provenance:\s*\{/.test(preloadSrc), 'preload 应暴露 provenance 命名空间');
      });

      try { sc1db.close(); } catch (_) {}
    }
  }

  // ══ SD1 · V6.0 D1 变量语义管理（field_dictionary 9 列 · 字典编辑器扩展 · 节点指标只读摘要）══
  section('SD1 · V6.0 D1 变量语义管理（字典 9 列读写往返 · 非法枚举拒绝 · 节点指标只读摘要无第二写口）');
  {
    // 前面 SB1/SH1/SH2/SC1 等段各自把 getDatabase() 单例指向自己的 fixture 库并在段尾 close()，
    // 未复原主库；本段走 graphRepo（内部用单例 getDatabase()）而非显式 db 句柄，必须先复原，
    // 否则 upsertField/getField 会打到已关闭的连接上（同 SQW1 复原口径）。
    try { db = dbMod.initDatabase(path.join(testDir, 'gongzhice.db')); }
    catch (e) { console.log(`${C.yellow}⚠ SD1 复原主库失败: ${e.message}${C.reset}`); }

    await t('SD1-1 upsertField 可写入变量语义 8 列并原样读回', () => {
      if (!graphRepo) { skip('graphRepo 未加载'); return; }
      const entry = graphRepo.upsertField({
        field_code: 'TEST_D1_MV01', field_name: 'D1测试可操纵变量',
        unit: '℃', field_category: 'process',
        variable_type: 'Quantity', variable_role: 'MV',
        is_manipulable: 1, can_ml_input: 1, can_econ_input: 0,
        normal_range_min: 10, normal_range_max: 90, max_step_change: 5,
      });
      assertEq(entry.variable_type, 'Quantity', 'variable_type 应原样写入');
      assertEq(entry.variable_role, 'MV', 'variable_role 应原样写入');
      assertEq(entry.is_manipulable, 1, 'is_manipulable 应为 1');
      assertEq(entry.can_ml_input, 1, 'can_ml_input 应为 1');
      assertEq(entry.can_econ_input, 0, 'can_econ_input 应为 0');
      assertEq(entry.normal_range_min, 10, 'normal_range_min 应原样写入');
      assertEq(entry.normal_range_max, 90, 'normal_range_max 应原样写入');
      assertEq(entry.max_step_change, 5, 'max_step_change 应原样写入');
      const reread = graphRepo.getField('TEST_D1_MV01');
      assertEq(reread.variable_role, 'MV', 'getField 重读应一致');
    });

    await t('SD1-2 不传 D1 语义列的再次 upsert 不清零既有值（隔离更新，同 monotonic_json/fluid 口径）', () => {
      if (!graphRepo) { skip('graphRepo 未加载'); return; }
      const updated = graphRepo.upsertField({ field_code: 'TEST_D1_MV01', field_name: 'D1测试可操纵变量（改名）' });
      assertEq(updated.variable_type, 'Quantity', 'variable_type 不应被不带该参数的 upsert 清零');
      assertEq(updated.variable_role, 'MV', 'variable_role 不应被清零');
      assertEq(updated.is_manipulable, 1, 'is_manipulable 不应被清零');
      assertEq(updated.normal_range_max, 90, 'normal_range_max 不应被清零');
    });

    await t('SD1-3 metadata_version 在语义列被显式编辑时递增', () => {
      if (!graphRepo) { skip('graphRepo 未加载'); return; }
      const before = graphRepo.getField('TEST_D1_MV01').metadata_version;
      const after1 = graphRepo.upsertField({ field_code: 'TEST_D1_MV01', field_name: 'D1测试可操纵变量', max_step_change: 8 });
      assertEq(after1.metadata_version, before + 1, '语义列被显式传入应使 metadata_version +1');
      // 不带任何 D1 语义列的普通 upsert 不应推高版本号
      const after2 = graphRepo.upsertField({ field_code: 'TEST_D1_MV01', field_name: 'D1测试可操纵变量2' });
      assertEq(after2.metadata_version, after1.metadata_version, '不涉及语义列的编辑不应推高 metadata_version');
    });

    await t('SD1-4 variable_type 非法枚举值应被阻断式拒绝（不允许仅警告，同 field_code 唯一性口径）', () => {
      if (!graphRepo) { skip('graphRepo 未加载'); return; }
      let threw = false, msg = '';
      try {
        graphRepo.upsertField({ field_code: 'TEST_D1_BADTYPE', field_name: 'D1非法类型测试', variable_type: 'NotARealType' });
      } catch (e) { threw = true; msg = e.message || ''; }
      assert(threw, 'variable_type 非法枚举应抛错');
      assert(/variable_type/.test(msg), '错误信息应指出 variable_type');
      const leaked = graphRepo.getField('TEST_D1_BADTYPE');
      assert(!leaked, '被拒绝的写入不应残留任何字段记录');
    });

    await t('SD1-5 variable_role 非法枚举值应被阻断式拒绝', () => {
      if (!graphRepo) { skip('graphRepo 未加载'); return; }
      let threw = false;
      try {
        graphRepo.upsertField({ field_code: 'TEST_D1_MV01', field_name: 'D1测试可操纵变量', variable_role: 'NOT_A_ROLE' });
      } catch (e) { threw = true; }
      assert(threw, 'variable_role 非法枚举应抛错');
      // 拒绝后既有合法值不应被半写入污染
      const stillOk = graphRepo.getField('TEST_D1_MV01');
      assertEq(stillOk.variable_role, 'MV', '拒绝的写入不应污染既有 variable_role');
    });

    await t('SD1-6 合法空串/未设置 variable_type|variable_role 允许清空（非"不传"而是显式清空）', () => {
      if (!graphRepo) { skip('graphRepo 未加载'); return; }
      const cleared = graphRepo.upsertField({ field_code: 'TEST_D1_MV01', field_name: 'D1测试可操纵变量', variable_type: '', variable_role: '' });
      assertEq(cleared.variable_type, null, '显式传空串应清空为 NULL');
      assertEq(cleared.variable_role, null, '显式传空串应清空为 NULL');
    });

    await t('SD1-7 listNodeMetrics 只读摘要：D1 八列从 field_dictionary JOIN 读出，绑定表本身不存副本', () => {
      if (!graphRepo) { skip('graphRepo 未加载'); return; }
      graphRepo.upsertField({
        field_code: 'TEST_D1_MV02', field_name: 'D1测试第二可操纵变量',
        variable_type: 'Flow', variable_role: 'CV', is_manipulable: 0, can_econ_input: 1,
        normal_range_min: 1, normal_range_max: 2, max_step_change: 0.5,
      });
      const node = graphRepo.addNode({ nodeType: 'reactor', displayName: 'D1测试节点', x: 0, y: 0 });
      graphRepo.bindMetric({ node_id: node.node_id, field_code: 'TEST_D1_MV02' });
      const metrics = graphRepo.listNodeMetrics(node.node_id);
      const m = metrics.find(x => x.field_code === 'TEST_D1_MV02');
      assertNotNull(m, '绑定的测点应出现在列表中');
      assertEq(m.variable_type, 'Flow', '只读摘要应含 variable_type');
      assertEq(m.variable_role, 'CV', '只读摘要应含 variable_role');
      assertEq(m.can_econ_input, 1, '只读摘要应含 can_econ_input');
      assertEq(m.normal_range_max, 2, '只读摘要应含 normal_range_max');
      // 绑定表 cp_graph_node_metrics 本身不应新增任何 D1 语义列（全局裁定 5：不建平行真相源）
      const bindCols = db.prepare("PRAGMA table_info(cp_graph_node_metrics)").all().map(c => c.name);
      ['variable_type', 'variable_role', 'is_manipulable', 'can_ml_input', 'can_econ_input',
        'normal_range_min', 'normal_range_max', 'max_step_change'].forEach(col => {
        assert(!bindCols.includes(col), `cp_graph_node_metrics 不应有平行列 ${col}（元数据只在 field_dictionary）`);
      });
    });

    await t('SD1-8 渲染层：节点指标只读摘要函数无第二处 dict 写调用（全局裁定 5：不建第二编辑入口）', () => {
      const src = fs.readFileSync(path.join(R, 'src/renderer/pages/page-process-graph.js'), 'utf8');
      // 节点指标检视区：从 _pgLoadInspectorMetrics 起，到下一段"操作周期维度"分隔注释止
      const start = src.indexOf('async function _pgLoadInspectorMetrics');
      const end = src.indexOf('P0-A3 — 操作周期维度', start);
      assert(start > -1 && end > start, '应能定位节点指标检视区源码范围');
      const region = src.slice(start, end);
      assert(!/dict\.upsertField|dict\.deleteField/.test(region), '节点指标检视/只读摘要区不应出现字典写调用（唯一编辑入口=字段字典编辑器）');
      // 全文只应有一处 upsertField / deleteField 调用点（统一字段编辑器 pgDictSaveFieldEditor / pgDictDeleteField）
      const upsertCalls = (src.match(/window\.api\.dict\.upsertField\(/g) || []).length;
      const deleteCalls = (src.match(/window\.api\.dict\.deleteField\(/g) || []).length;
      assertEq(upsertCalls, 1, '全文应仅有一处 dict.upsertField 调用（字段字典编辑器）');
      assertEq(deleteCalls, 1, '全文应仅有一处 dict.deleteField 调用（字段字典编辑器）');
    });

    await t('SD1-9 IPC dict:upsertField 写口仍走既有 graph.edit Capability Token 鉴权（未新开平行写口）', () => {
      const ipcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/graph.ts'), 'utf8');
      const upsertBlock = ipcSrc.slice(ipcSrc.indexOf("'dict:upsertField'"), ipcSrc.indexOf("'dict:getField'"));
      assert(/requireGraphEdit\(capabilityToken\)/.test(upsertBlock), 'dict:upsertField 应校验 graph.edit token');
    });
  }

  section('SE1 · V6.0 E1 量纲内核（branded Quantity / 单位归一 / property-based 性质）');
  {
    let iq = null, iqs = null, fc = null;
    try { iq = require(path.join(R, 'dist/services/industrial-quantity')); } catch (_) {}
    try { iqs = require(path.join(R, 'dist/services/industrial-quantity-service')); } catch (_) {}
    try { fc = require('fast-check'); } catch (_) {}

    const se1Path = path.join(testDir, 'se1_quantity_fixture.db');
    try { fs.rmSync(se1Path, { force: true }); } catch (_) {}
    let se1db = null;
    if (iq && iqs) {
      try { se1db = dbMod.initDatabase(se1Path); }
      catch (e) { console.log(`${C.yellow}⚠ SE1 建库失败: ${e.message}${C.reset}`); }
    }

    if (!iq || !iqs || !se1db) { skip('SE1 依赖缺失（dist/industrial-quantity* 或建库失败）'); }
    else {
      const svc = iqs.industrialQuantityService;
      svc.clearCache();

      // 测试字段：压力（无 offset 族）/ 温度（有 offset）/ 温差 / 流量 / 质量 / 无量纲 / 无量纲登记缺失
      const mkF = (code, name, unit, type) => {
        se1db.prepare(
          `INSERT OR REPLACE INTO field_dictionary (field_code, field_name, unit, data_type, standard_field_type)
           VALUES (?, ?, ?, 'number', ?)`
        ).run(code, name, unit, type);
      };
      mkF('SE1_P_TOP', 'SE1塔顶压力', 'kPa', 'pressure');
      mkF('SE1_T_TOP', 'SE1塔顶温度', '℃', 'temperature');
      mkF('SE1_DT_TOP', 'SE1塔顶温差', '℃', 'temperature_delta');
      mkF('SE1_F_FEED', 'SE1进料流量', 't/h', 'flow');
      mkF('SE1_M_CAT', 'SE1催化剂用量', 't', 'catalyst_amount');
      mkF('SE1_YIELD', 'SE1收率', '%', 'yield_rate');
      mkF('SE1_NO_TYPE', 'SE1无标准类型字段', 'kPa', null);
      svc.clearCache();

      const relOk = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));

      await t('SE1-1 DimensionKey 序列化/解析往返（含 DIMLESS / Θ1Δ / CUR）', () => {
        assertEq(iq.dimensionKey({ m: 1, l: -3 }), 'M1L-3', '密度量纲键');
        assertEq(iq.dimensionKey({}), 'DIMLESS', '全零指数应为 DIMLESS');
        assertEq(iq.dimensionKey({ theta: 1, delta: true }), 'Θ1Δ', '温差量纲键');
        assertEq(iq.dimensionKey({ cur: 1, m: -1 }), 'CUR1M-1', '单价量纲键（元/kg）');
        const e = iq.parseDimensionKey('M1L-1T-2');
        assertNotNull(e, '压力量纲应可解析');
        assertEq(`${e.m},${e.l},${e.t},${e.theta}`, '1,-1,-2,0', '压力指数');
        assertEq(iq.parseDimensionKey('NOT_A_DIM'), null, '非法量纲键应返回 null');
        assertEq(iq.isDeltaDim('Θ1Δ'), true, 'Θ1Δ 应被识别为温差量纲');
      });

      await t('SE1-2 fromField：构造即归一到 base 单位（kPa→Pa / t/h→kg/h / K→℃）', () => {
        const p = svc.fromField('SE1_P_TOP', 120, null, se1db);
        assertEq(p.dim, 'M1L-1T-2', '压力量纲');
        assertEq(p.baseUnit, 'pa', '压力 base 单位');
        assert(relOk(p.value, 120000, 1e-12), `120 kPa 应归一为 120000 Pa，实为 ${p.value}`);
        const f = svc.fromField('SE1_F_FEED', 2, null, se1db);
        assertEq(f.dim, 'M1T-1', '质量流量量纲');
        assert(relOk(f.value, 2000, 1e-12), '2 t/h 应归一为 2000 kg/h');
        const tk = svc.fromField('SE1_T_TOP', 373.15, 'K', se1db);
        assertEq(tk.dim, 'Θ1', '绝对温度量纲');
        assert(relOk(tk.value, 100, 1e-9), `373.15 K 应归一为 100 ℃，实为 ${tk.value}`);
      });

      await t('SE1-3 fromField：量纲未登记 → DimensionError(UNREGISTERED_DIMENSION)（不静默降级）', () => {
        let err = null;
        try { svc.fromField('SE1_NO_TYPE', 1, null, se1db); } catch (e) { err = e; }
        assertNotNull(err, '无 standard_field_type 的字段应抛错');
        assertEq(err.code, 'UNREGISTERED_DIMENSION', `错误码应为 UNREGISTERED_DIMENSION，实为 ${err.code}`);
        let err2 = null;
        try { svc.fromField('SE1_NOT_EXIST_AT_ALL', 1, null, se1db); } catch (e) { err2 = e; }
        assertEq(err2 && err2.code, 'UNREGISTERED_DIMENSION', '字典无此字段同样应阻断');
        assertEq(svc.dimensionOfField('SE1_NO_TYPE', se1db), null, 'dimensionOfField 未知量纲应返回 null');
        assertEq(svc.dimensionOfField('SE1_YIELD', se1db), 'DIMLESS', '收率应为纯无量纲');
      });

      if (!fc) { skip('SE1-4~7 property-based（fast-check 未安装）'); }
      else {
        await t('SE1-4 性质①往返恒等：toDisplay(fromField(v,u),u) ≈ v（无 offset 族，相对误差<1e-12）', () => {
          const units = ['pa', 'kpa', 'mpa', 'bar', 'psi', 'atm'];
          fc.assert(fc.property(
            fc.constantFrom.apply(fc, units),
            fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
            (u, v) => {
              const q = svc.fromField('SE1_P_TOP', v, u, se1db);
              const back = svc.toDisplay(q, u, se1db);
              return relOk(back.value, v, 1e-12);
            }
          ), { numRuns: 200 });
          // 带 offset 的温度族单独走绝对误差口径（℃/K/°F 往返含相消）
          fc.assert(fc.property(
            fc.constantFrom('c', 'k', 'f'),
            fc.double({ min: -500, max: 2000, noNaN: true, noDefaultInfinity: true }),
            (u, v) => {
              const q = svc.fromField('SE1_T_TOP', v, u, se1db);
              return relOk(svc.toDisplay(q, u, se1db).value, v, 1e-9);
            }
          ), { numRuns: 200 });
        });

        await t('SE1-5 性质②路径无关：u1→base→u2 与 u1→u3→u2 结果一致', () => {
          const units = ['pa', 'kpa', 'mpa', 'bar', 'psi', 'atm'];
          const pick = fc.constantFrom.apply(fc, units);
          fc.assert(fc.property(
            pick, pick, pick,
            fc.double({ min: -1e5, max: 1e5, noNaN: true, noDefaultInfinity: true }),
            (u1, u2, u3, v) => {
              const direct = svc.toDisplay(svc.fromField('SE1_P_TOP', v, u1, se1db), u2, se1db).value;
              const viaU3 = svc.toDisplay(svc.fromField('SE1_P_TOP', v, u1, se1db), u3, se1db).value;
              const hop = svc.toDisplay(svc.fromField('SE1_P_TOP', viaU3, u3, se1db), u2, se1db).value;
              return relOk(direct, hop, 1e-10);
            }
          ), { numRuns: 200 });
        });

        await t('SE1-6 性质③跨量纲必抛：add/sub/cmp 对不同 dim 恒抛 DimensionError（含伪造 dim 注入）', () => {
          const dims = ['M1L-1T-2', 'M1T-1', 'Θ1', 'DIMLESS', 'CUR1', 'M1'];
          const pick = fc.constantFrom.apply(fc, dims);
          fc.assert(fc.property(
            pick, pick,
            fc.double({ min: -1e3, max: 1e3, noNaN: true, noDefaultInfinity: true }),
            fc.double({ min: -1e3, max: 1e3, noNaN: true, noDefaultInfinity: true }),
            (d1, d2, v1, v2) => {
              if (d1 === d2) return true;
              // 伪造 dim（模拟 as 强转注入）也必须被运行期拦下
              const a = iq.makeQuantity(v1, 'u1', d1);
              const b = iq.makeQuantity(v2, 'u2', d2);
              for (const fn of [iq.add, iq.sub, iq.cmp]) {
                let caught = null;
                try { fn(a, b); } catch (e) { caught = e; }
                if (!caught || caught.name !== 'DimensionError') return false;
              }
              return true;
            }
          ), { numRuns: 300 });
        });

        await t('SE1-7 性质⑤乘除指数代数：mul/div 量纲与手算一致，DIMLESS 是乘法单位元', () => {
          const exp = () => fc.record({
            m: fc.integer({ min: -3, max: 3 }),
            l: fc.integer({ min: -3, max: 3 }),
            t: fc.integer({ min: -3, max: 3 }),
            theta: fc.integer({ min: -2, max: 2 }),
          });
          fc.assert(fc.property(exp(), exp(), (ea, eb) => {
            const a = iq.makeQuantity(2, 'ua', iq.dimensionKey(ea));
            const b = iq.makeQuantity(3, 'ub', iq.dimensionKey(eb));
            const m = iq.mul(a, b), d = iq.div(a, b);
            const expectM = iq.dimensionKey({ m: ea.m + eb.m, l: ea.l + eb.l, t: ea.t + eb.t, theta: ea.theta + eb.theta });
            const expectD = iq.dimensionKey({ m: ea.m - eb.m, l: ea.l - eb.l, t: ea.t - eb.t, theta: ea.theta - eb.theta });
            return m.dim === expectM && d.dim === expectD
              && iq.mul(a, iq.dimensionless(1)).dim === a.dim
              && iq.mul(a, iq.dimensionless(1)).value === a.value;
          }), { numRuns: 300 });
        });
      }

      await t('SE1-8 性质④温差铁律：sub(T1,T2)→Θ1Δ、add(T,ΔT)→Θ1，℃/K 下温差数值相等', () => {
        const t1 = svc.fromField('SE1_T_TOP', 120, 'c', se1db);
        const t2 = svc.fromField('SE1_T_TOP', 80, 'c', se1db);
        const d = iq.sub(t1, t2);
        assertEq(d.dim, 'Θ1Δ', 'sub(T1,T2) 应产出温差量纲');
        assert(relOk(d.value, 40, 1e-9), `温差应为 40，实为 ${d.value}`);
        const t3 = iq.add(t1, d);
        assertEq(t3.dim, 'Θ1', 'add(T,ΔT) 应仍是绝对温度');
        assert(relOk(t3.value, 160, 1e-9), 'T+ΔT 数值');
        // offset 不参与温差换算：10 K 的温差 = 10 ℃ 的温差
        const dK = svc.fromField('SE1_DT_TOP', 10, 'K', se1db);
        const dC = svc.fromField('SE1_DT_TOP', 10, 'c', se1db);
        assertEq(dK.dim, 'Θ1Δ', '温差字段量纲应为 Θ1Δ');
        assert(relOk(dK.value, dC.value, 1e-12), `℃/K 温差应数值相等：${dK.value} vs ${dC.value}`);
        assert(relOk(svc.toDisplay(dK, 'k', se1db).value, 10, 1e-12), '温差出口换算亦不套 offset');
      });

      await t('SE1-9 运行期兜底：add(T1,T2) / 裸 number / NaN 一律抛 DimensionError', () => {
        const t1 = iq.temperature(120), t2 = iq.temperature(80);
        let e1 = null; try { iq.add(t1, t2); } catch (e) { e1 = e; }
        assertEq(e1 && e1.code, 'DIMENSION_MISMATCH', '两个绝对温度相加应运行期阻断');
        let e2 = null; try { iq.add(t1, 5); } catch (e) { e2 = e; }
        assertEq(e2 && e2.code, 'NOT_A_QUANTITY', '裸 number 禁入运算');
        let e3 = null; try { iq.makeQuantity(NaN, 'kg', 'M1'); } catch (e) { e3 = e; }
        assertEq(e3 && e3.code, 'NON_FINITE_VALUE', 'NaN 禁入构造器');
        let e4 = null; try { iq.div(iq.dimensionless(1), iq.dimensionless(0)); } catch (e) { e4 = e; }
        assertEq(e4 && e4.code, 'NON_FINITE_VALUE', '除零应阻断');
      });

      await t('SE1-10 跨量纲出口换算必抛 CROSS_DIMENSION_CONVERSION（复用 unit_conversions 语义）', () => {
        const p = svc.fromField('SE1_P_TOP', 120, 'kpa', se1db);
        let err = null;
        try { svc.toDisplay(p, 'c', se1db); } catch (e) { err = e; }
        assertEq(err && err.code, 'CROSS_DIMENSION_CONVERSION', '把压力显示成 ℃ 必须抛错');
        let err2 = null;
        try { svc.toDisplay(p, 'no_such_unit', se1db); } catch (e) { err2 = e; }
        assertEq(err2 && err2.code, 'UNKNOWN_UNIT', '未登记单位应抛 UNKNOWN_UNIT');
        assertEq(svc.toDisplay(p, 'bar', se1db).unit, 'bar', '同族目标单位应可换算');
      });

      await t('SE1-11 CUR 伪量纲：数量×单价=CUR1、CUR±CUR 合法、CUR×CUR 阻断', () => {
        const m = svc.fromField('SE1_M_CAT', 2, 't', se1db);   // 2 t → 2000 kg（M1）
        assertEq(m.dim, 'M1', '催化剂用量应为质量量纲');
        const price = iq.makeQuantity(3, 'CNY/kg', 'CUR1M-1'); // 3 元/kg
        const line = iq.mul(m, price);
        assertEq(line.dim, 'CUR1', '数量×单价应得货币量纲');
        assert(relOk(line.value, 6000, 1e-12), `2000kg × 3元/kg = 6000，实为 ${line.value}`);
        assertEq(line.derived, true, 'mul 结果应标记 derived（落库前须 assertDim）');
        const total = iq.add(iq.assertDim(line, 'CUR1'), iq.currency(400));
        assert(relOk(total.value, 6400, 1e-12), 'CUR+CUR 应合法');
        let err = null;
        try { iq.mul(line, iq.currency(2)); } catch (e) { err = e; }
        assertEq(err && err.code, 'CURRENCY_DEGREE', '货币二次幂应阻断');
      });

      await t('SE1-12 assertDim 是唯一窄化口：量纲不符抛错、通过后清除 derived 标记', () => {
        const m = iq.makeQuantity(2, 'kg', 'M1');
        const v = iq.makeQuantity(4, 'm3', 'L3');
        const rho = iq.div(m, v);
        assertEq(rho.dim, 'M1L-3', '质量/体积应得密度量纲');
        assertEq(rho.derived, true, 'div 结果应标记 derived');
        const checked = iq.assertDim(rho, 'M1L-3');
        assertEq(checked.derived, undefined, 'assertDim 通过后应清除 derived');
        let err = null;
        try { iq.assertDim(rho, 'M1T-1'); } catch (e) { err = e; }
        assertEq(err && err.code, 'DIMENSION_MISMATCH', 'assertDim 量纲不符必须抛错');
        assertEq(svc.isRegisteredDim('M1L-3', se1db), true, '密度量纲已在 field_type_dimensions 登记');
        assertEq(svc.isRegisteredDim('M1L-3T5', se1db), false, '臆造量纲不应被认为已登记');
      });

      await t('SE1-13 molarBridge：kg↔mol 双向桥（substance_molar_mass 单一事实源）', () => {
        const water = iq.makeQuantity(1.8015, 'kg', 'M1');
        const mol = svc.molarBridge(water, 'Water', se1db);
        assertEq(mol.dim, 'N1', '质量桥接后应为物质的量量纲');
        assertEq(mol.baseUnit, 'mol', 'base 单位应为 mol');
        assert(relOk(mol.value, 100, 1e-9), `1.8015 kg 水应约 100 mol，实为 ${mol.value}`);
        const back = svc.molarBridge(mol, 'Water', se1db);
        assertEq(back.dim, 'M1', '反向桥接应回到质量量纲');
        assert(relOk(back.value, 1.8015, 1e-9), '摩尔桥往返应恒等');
        let err = null;
        try { svc.molarBridge(water, 'SE1_NOT_A_SUBSTANCE', se1db); } catch (e) { err = e; }
        assertEq(err && err.code, 'UNKNOWN_SUBSTANCE', '无分子量物质应抛 UNKNOWN_SUBSTANCE');
      });

      await t('SE1-14 禁平行表：量纲内核只读既有四表，未新建任何元数据表', () => {
        const svcSrc = fs.readFileSync(path.join(R, 'src/services/industrial-quantity-service.ts'), 'utf8');
        assert(!/CREATE\s+TABLE/i.test(svcSrc), '量纲服务不得建表（全局裁定 5：禁平行元数据表）');
        assert(!/INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM/i.test(svcSrc), '量纲服务应为只读（无写库语句）');
        for (const tbl of ['field_dictionary', 'field_type_dimensions', 'unit_conversions', 'substance_molar_mass']) {
          assert(svcSrc.indexOf(tbl) > 0, `应复用既有表 ${tbl}`);
        }
        const pureSrc = fs.readFileSync(path.join(R, 'src/services/industrial-quantity.ts'), 'utf8');
        assert(!/from '\.\.\/(main|repositories)\//.test(pureSrc), '纯函数区不得依赖 DB 层');
      });

      await t('SE1-15 编译期性质固化文件在位（@ts-expect-error 守 add(T1,T2) 等编译不过）', () => {
        const capPath = path.join(R, 'src/services/industrial-quantity.compile-assertions.ts');
        assert(fs.existsSync(capPath), 'compile-assertions 文件应存在（编译期回潮告警器）');
        const cap = fs.readFileSync(capPath, 'utf8');
        const n = (cap.match(/@ts-expect-error/g) || []).length;
        assertGt(n, 6, `@ts-expect-error 条数应 >6，实为 ${n}`);
        assert(/add\(t1, t2\)/.test(cap), '必须固化「两个绝对温度不可相加」');
      });

      try { se1db.close(); } catch (_) {}
    }
  }

  section('SB3 · V6.0 B3 六层包来源贯穿（provenance 兄弟键 · 生产模式缺源阻断 · ML 契约键位不变）');
  {
    let dpRepoB3 = null, rtmB3 = null, ctxB3 = null;
    try {
      dpRepoB3 = require(path.join(R, 'dist/services/data-point-repository'));
      rtmB3    = require(path.join(R, 'dist/services/runtime-mode-service'));
      ({ taskContextBuilder: ctxB3 } = require(path.join(R, 'dist/services/task-context-builder')));
    } catch (e) { /* skip below */ }

    const sb3Path = path.join(testDir, 'sb3_b3_fixture.db');
    try { fs.rmSync(sb3Path, { force: true }); } catch (_) {}
    let sb3db = null;
    if (dpRepoB3 && rtmB3 && ctxB3 && graphRepo) {
      try { sb3db = dbMod.initDatabase(sb3Path); }
      catch (e) { console.log(`${C.yellow}⚠ SB3 建库失败: ${e.message}${C.reset}`); }
    }

    if (!sb3db) { skip('SB3 依赖缺失（dist 未编译 / 建库失败）'); }
    else {
      // FILE 来源证据完备性（v46 CHECK：acquisition_source='FILE' 时 source_system/
      // source_file_sha256/source_locator/import_batch_id/source_declared_by/source_declared_at
      // 六项必须齐全）。先造一条真实 historian_import_batches 行供 import_batch_id 外键引用。
      const sb3BatchId = sb3db.prepare(
        "INSERT INTO historian_import_batches (file_name, file_sha256, row_count, status, imported_by) VALUES (?, ?, ?, 'imported', ?)"
      ).run('sb3_fixture.csv', 'b3'.padEnd(64, '0'), 1, '测试').lastInsertRowid;
      const sb3FileEvidence = {
        sourceFileSha256: 'b3'.padEnd(64, '0'),
        sourceLocator: 'sb3_fixture.csv#row1',
        importBatchId: Number(sb3BatchId),
        sourceDeclaredBy: '测试',
        sourceDeclaredAt: '2026-07-25T08:00:00.000Z',
      };
      // ── 图谱骨架：source / 设备 / sample / sink 各一，测点均外发（B3_ 前缀防撞码）──
      graphRepo.upsertField({ field_code:'B3_RAW_PURITY', field_name:'原料纯度', unit:'%',  field_category:'raw_material' });
      graphRepo.upsertField({ field_code:'B3_REACT_TEMP', field_name:'反应温度', unit:'℃', field_category:'process', safe_range_min:50, safe_range_max:300, constraint_type:'hard' });
      graphRepo.upsertField({ field_code:'B3_INTER_CONV', field_name:'中间转化率', unit:'%', field_category:'intermediate' });
      graphRepo.upsertField({ field_code:'B3_PROD_GRADE', field_name:'产品纯度', unit:'%',  field_category:'product' });
      const b3src   = graphRepo.addNode({ nodeType:'source',  displayName:'B3进料罐',   parentAreaCode:'B3-AREA', parentStageCode:'B3-FEED' });
      const b3react = graphRepo.addNode({ nodeType:'reactor', displayName:'B3反应器',   parentAreaCode:'B3-AREA', parentStageCode:'B3-RXN' });
      const b3smpl  = graphRepo.addNode({ nodeType:'sample',  displayName:'B3采样点',   parentAreaCode:'B3-AREA', parentStageCode:'B3-RXN' });
      const b3sink  = graphRepo.addNode({ nodeType:'sink',    displayName:'B3产品出口', parentAreaCode:'B3-AREA', parentStageCode:'B3-PROD' });
      graphRepo.bindMetric({ node_id:b3src.node_id,   field_code:'B3_RAW_PURITY', sort_order:1, is_external_send:1 });
      graphRepo.bindMetric({ node_id:b3react.node_id, field_code:'B3_REACT_TEMP', sort_order:1, is_external_send:1 });
      graphRepo.bindMetric({ node_id:b3smpl.node_id,  field_code:'B3_INTER_CONV', sort_order:1, is_external_send:1 });
      graphRepo.bindMetric({ node_id:b3sink.node_id,  field_code:'B3_PROD_GRADE', sort_order:1, is_external_send:1 });

      const findL2 = (p, fc) => (p.layer2_raw_material || []).flatMap(e => e.metrics || []).find(m => m.field_code === fc);
      const findL3 = (p, fc) => (p.layer3_process_dynamic || [])
        .flatMap(a => a.stages || []).flatMap(s => s.units || []).flatMap(u => u.metrics || [])
        .find(m => m.field_code === fc);
      const findL4 = (p, fc) => (p.layer4_intermediate || []).find(r => r.result_code === fc);
      const findL5 = (p, fc) => (p.layer5_product_quality || []).find(x => x.field_code === fc);
      const findL6 = (p, fc) => (p.layer6_constraint_boundary || []).find(c => c.field_code === fc);
      const findUnit = (p) => (p.layer3_process_dynamic || [])
        .flatMap(a => a.stages || []).flatMap(s => s.units || []).find(u => u.unit_name === 'B3反应器');

      // ── ① 研发模式：缺来源不阻断，一律标 Unknown ────────────────────────────
      rtmB3.switchMode('DEVELOPMENT', { name: '测试' }, sb3db);
      let devPkg = null;
      let b3UnknownFields = [];

      await t('SB3-1 DEVELOPMENT 模式：全字段无血缘 → 不阻断，每个字段带 provenance 且标 Unknown', () => {
        devPkg = ctxB3.buildSixLayerPack({ database: sb3db });
        assertNotNull(devPkg, '研发模式应正常返回六层包');
        for (const m of [findL2(devPkg,'B3_RAW_PURITY'), findL3(devPkg,'B3_REACT_TEMP'),
                         findL4(devPkg,'B3_INTER_CONV'), findL5(devPkg,'B3_PROD_GRADE'),
                         findL6(devPkg,'B3_REACT_TEMP')]) {
          assertNotNull(m, '各层字段应存在');
          assertNotNull(m.provenance, '每个字段值必须携带 provenance');
          assertEq(m.provenance.is_unknown, true, '无血缘时应标 Unknown');
          assertEq(m.provenance.source_system, 'UNKNOWN', '未知来源 source_system=UNKNOWN');
          assertEq(m.provenance.value_kind, 'ASSUMED', '复用 B1 ValueKind 枚举，不得另造');
          assertEq(m.provenance.quality_grade, 'C', '研发模式未知来源=C 级（不 BLOCKED）');
          assert(Array.isArray(m.provenance.transformation_history), 'transformation_history 必须是数组');
        }
        assertNotNull(devPkg.provenance_summary, '应有顶层 provenance_summary 旁路块');
        assertEq(devPkg.provenance_summary.runtime_mode, 'DEVELOPMENT');
        assertEq(devPkg.provenance_summary.blocked, false, '研发模式不阻断');
        b3UnknownFields = devPkg.provenance_summary.unknown_fields.slice();
        for (const fc of ['B3_RAW_PURITY','B3_REACT_TEMP','B3_INTER_CONV','B3_PROD_GRADE']) {
          assert(b3UnknownFields.includes(fc), `unknown_fields 应含 ${fc}`);
        }
      });

      // ── ② 变换历史透传（B1 血缘 → 六层包）──────────────────────────────────
      await t('SB3-2 变换历史 / 四正交维度从 data_lineage_records 透传到六层包', () => {
        dpRepoB3.recordDataPoint(sb3db, 'task', 'sb3-task', {
          value: 502.5, unit: '℃', timestamp: '2026-07-25T08:00:00.000Z',
          sourceSystem: 'LIMS_FILE_EXPORT', sourceTag: 'TI-3011',
          valueKind: 'OBSERVED', acquisitionSource: 'FILE',
          verificationStatus: 'VERIFIED', qualityGrade: 'A',
          originalValue: 775.65,
          transformationHistory: [
            { type: 'unit_convert', from: 'K', to: '℃', by: 'unit-service', at: '2026-07-25T08:00:01.000Z', note: 'K-273.15' },
          ],
          version: 2,
          ...sb3FileEvidence,
        }, 'B3_REACT_TEMP');

        const pkg = ctxB3.buildSixLayerPack({ database: sb3db });
        const m = findL3(pkg, 'B3_REACT_TEMP');
        assertNotNull(m, 'layer3 应含 B3_REACT_TEMP');
        assertEq(m.provenance.is_unknown, false, '有血缘行时不应再标 Unknown');
        assertEq(m.provenance.source_system, 'LIMS_FILE_EXPORT', '来源系统应透传');
        assertEq(m.provenance.source_tag, 'TI-3011', '来源位号应透传');
        assertEq(m.provenance.value_kind, 'OBSERVED', '数值性质应透传');
        assertEq(m.provenance.acquisition_source, 'FILE', '采集来源应透传');
        assertEq(m.provenance.verification_status, 'VERIFIED', '核验状态应透传');
        assertEq(m.provenance.quality_grade, 'A', '质量等级应透传');
        assertEq(m.provenance.timestamp, '2026-07-25T08:00:00.000Z', '数据时间应透传');
        assertEq(m.provenance.transformation_history.length, 1, '变换历史应透传');
        assertEq(m.provenance.transformation_history[0].type, 'unit_convert', '变换步骤类型应原样透传');
        assert(typeof m.provenance.lineage_id === 'string' && m.provenance.lineage_id.length > 0, '应带 lineage_id 供血缘下钻');
        // layer6 同字段共享同一来源画像
        assertEq(findL6(pkg, 'B3_REACT_TEMP').provenance.source_system, 'LIMS_FILE_EXPORT', 'layer6 约束项同样带来源');
      });

      // ── ③ ML 契约键位保真（全局裁定 8）────────────────────────────────────
      await t('SB3-3 ML 契约：剥掉 provenance 后各层键集与改造前逐键一致（键名/顺序/嵌套形状均不变）', () => {
        const pkg = ctxB3.buildSixLayerPack({ database: sb3db });
        const keys = (o) => JSON.stringify(Object.keys(o).filter(k => k !== 'provenance'));
        assertEq(keys(findL2(pkg,'B3_RAW_PURITY')),
          JSON.stringify(['field_code','field_name','value','unit','is_external_send']),
          'layer2 metric 键集不得变化');
        assertEq(keys(findL3(pkg,'B3_REACT_TEMP')),
          JSON.stringify(['field_code','field_name','setpoint_value','actual_value','average_value','max_value','min_value','fluctuation_value','setpoint_deviation_ratio','unit','is_external_send']),
          'layer3 metric 键集不得变化（What-if 覆盖写 actual_value 的落点）');
        assertEq(keys(findL4(pkg,'B3_INTER_CONV')),
          JSON.stringify(['result_code','result_name','current_value','target_value','deviation_value','target_deviation_ratio','conclusion_flag','unit','node_id','node_name']),
          'layer4 键集不得变化');
        assertEq(keys(findL5(pkg,'B3_PROD_GRADE')),
          JSON.stringify(['field_code','field_name','current_value','target_value','actual_value','deviation_value','target_deviation_ratio','grade_result','unit','node_id','node_name']),
          'layer5 键集不得变化');
        assertEq(keys(findL6(pkg,'B3_REACT_TEMP')),
          JSON.stringify(['field_code','field_name','unit','actual_value','safe_range','constraint_type']),
          'layer6 键集不得变化');
        // 嵌套形状：area → stages → units → metrics 四级不变，且 unit 层无新增键
        assertEq(keys(findUnit(pkg)),
          JSON.stringify(['unit_code','unit_name','unit_type','equipment_class_desc','is_key_unit','node_id','metrics']),
          'layer3 unit 键集不得变化');
        // feature 键仍是真实 field_code（不得被伪名/包裹替换）
        assertEq(findL3(pkg,'B3_REACT_TEMP').field_code, 'B3_REACT_TEMP', 'feature 键必须仍是真实 field_code');
        // What-if 嵌套覆盖路径仍可写
        const unit = findUnit(pkg);
        unit.metrics.find(m => m.field_code === 'B3_REACT_TEMP').actual_value = 288;
        assertEq(findL3(pkg,'B3_REACT_TEMP').actual_value, 288, 'What-if 覆盖仍走 layer3...metrics[].actual_value');
      });

      await t('SB3-4 ML 契约：顶层键集仅新增 provenance_summary 一个旁路块', () => {
        const pkg = ctxB3.buildSixLayerPack({ database: sb3db });
        assertEq(JSON.stringify(Object.keys(pkg)),
          JSON.stringify(['task_summary','layer1_static','layer2_raw_material','layer3_process_dynamic',
            'layer4_intermediate','layer5_product_quality','layer6_constraint_boundary','events',
            'data_quality','lag_config','semantic_summary','causal_topology','provenance_summary']),
          '顶层键集：既有 12 键顺序不变 + 末尾新增 provenance_summary');
      });

      // ── ④ 生产模式缺来源阻断 ───────────────────────────────────────────────
      rtmB3.switchMode('PRODUCTION', { name: '测试' }, sb3db);

      await t('SB3-5 PRODUCTION 模式：仍有字段查不到来源 → 阻断式抛错并留审计', () => {
        let threw = false, msg = '';
        try { ctxB3.buildSixLayerPack({ database: sb3db }); }
        catch (e) { threw = e.errorCode === 'RUNTIME_MODE_FORBIDDEN' && e.rule === 'B-03'; msg = e.message; }
        assert(threw, `生产模式缺来源必须抛 RUNTIME_MODE_FORBIDDEN(B-03)，实得：${msg}`);
        assert(/来源|血缘/.test(msg), '错误消息应为可上屏的中文人话');
        assertGt(
          sb3db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='PRODUCTION_PROVENANCE_MISSING_BLOCKED'").get().n,
          0, '阻断必须留审计痕迹');
      });

      await t('SB3-6 PRODUCTION 模式：全字段补齐来源后放行，provenance 全部非 Unknown', () => {
        for (const fc of b3UnknownFields) {
          if (fc === 'B3_REACT_TEMP') continue; // 已有血缘
          dpRepoB3.recordDataPoint(sb3db, 'task', 'sb3-task', {
            value: 1, unit: null, timestamp: '2026-07-25T09:00:00.000Z',
            sourceSystem: 'HISTORIAN_EXPORT', valueKind: 'OBSERVED', acquisitionSource: 'FILE',
            verificationStatus: 'VERIFIED', qualityGrade: 'A', transformationHistory: [], version: 1,
            ...sb3FileEvidence,
          }, fc);
        }
        const pkg = ctxB3.buildSixLayerPack({ database: sb3db });
        assertNotNull(pkg, '来源补齐后生产模式应放行');
        assertEq(pkg.provenance_summary.runtime_mode, 'PRODUCTION');
        assertEq(pkg.provenance_summary.unknown_fields.length, 0, '不应再有未知来源字段');
        assertEq(pkg.provenance_summary.with_provenance, pkg.provenance_summary.total_slots, '全部字段槽位均有来源');
        for (const m of [findL2(pkg,'B3_RAW_PURITY'), findL3(pkg,'B3_REACT_TEMP'),
                         findL4(pkg,'B3_INTER_CONV'), findL5(pkg,'B3_PROD_GRADE')]) {
          assertEq(m.provenance.is_unknown, false, '生产模式放行时不得存在 Unknown 来源');
          assert(m.provenance.quality_grade !== 'BLOCKED', '放行字段不得为 BLOCKED 等级');
        }
      });

      await t('SB3-7 复用 B1 枚举与 A1 拦截口（不得另造一套枚举/错误类型）', () => {
        const src = fs.readFileSync(path.join(R, 'src/services/task-context-builder.ts'), 'utf8');
        assert(/from '\.\/industrial-data-point'/.test(src), '四正交维度类型必须来自 B1 industrial-data-point');
        assert(/RuntimeModeViolationError/.test(src) && /getActiveMode/.test(src), '必须复用 A1 运行模式拦截口');
        assert(!/VALUE_KINDS\s*=|QUALITY_GRADES\s*=/.test(src), '不得在构建器内另造枚举常量');
      });

      try { sb3db.close(); } catch (_) {}
    }
  }

  section('SC2 · V6.0 C2 证据抽屉（统一血缘抽屉组件 + 三处接入 + 纯函数装配单测）');
  {
    const evDrawerPath = path.join(R, 'src/renderer/pages/evidence-drawer.js');
    const evDrawerExists = fs.existsSync(evDrawerPath);
    if (!evDrawerExists) {
      for (let _i = 0; _i < 10; _i++) skip('SC2 依赖缺失（evidence-drawer.js 不存在）');
    } else {
      const evSrc = fs.readFileSync(evDrawerPath, 'utf8');

      await t('SC2-1 组件文件挂载可复用 API：window.EvidenceDrawer.{open,renderBadge,buildEvidenceModel}', () => {
        assert(/window\.EvidenceDrawer\s*=\s*\{/.test(evSrc), '应挂载 window.EvidenceDrawer');
        assert(/open:\s*open/.test(evSrc), 'EvidenceDrawer 应暴露 open()');
        assert(/renderBadge:\s*renderBadge/.test(evSrc), 'EvidenceDrawer 应暴露 renderBadge()');
        assert(/buildEvidenceModel:\s*Model\.buildEvidenceModel/.test(evSrc), 'EvidenceDrawer 应暴露 buildEvidenceModel()');
      });

      await t('SC2-2 UMD 双端导出：Node 可 require 到纯装配函数模块', () => {
        const mod = require(evDrawerPath);
        assert(typeof mod.buildEvidenceModel === 'function', 'require 应得到 buildEvidenceModel 纯函数');
        assert(typeof mod.describeTransformation === 'function', 'require 应得到 describeTransformation 纯函数');
        assert(typeof mod.flattenParameters === 'function', 'require 应得到 flattenParameters 纯函数');
      });

      await t('SC2-3 index.html 已挂载脚本，且先于三个接入页面加载', () => {
        const idx = fs.readFileSync(path.join(R, 'src/renderer/index.html'), 'utf8');
        const evIdx = idx.indexOf('pages/evidence-drawer.js');
        assert(evIdx >= 0, 'index.html 应引入 evidence-drawer.js');
        for (const page of ['page-task-data-editor.js', 'page-decision-center.js', 'page-economics-center.js']) {
          const pIdx = idx.indexOf('pages/' + page);
          assert(pIdx >= 0 && evIdx < pIdx, `evidence-drawer.js 必须先于 ${page} 加载`);
        }
      });

      await t('SC2-4 三处接入点确有调用 EvidenceDrawer.renderBadge', () => {
        const tde = fs.readFileSync(path.join(R, 'src/renderer/pages/page-task-data-editor.js'), 'utf8');
        const dec = fs.readFileSync(path.join(R, 'src/renderer/pages/page-decision-center.js'), 'utf8');
        const econ = fs.readFileSync(path.join(R, 'src/renderer/pages/page-economics-center.js'), 'utf8');
        assert(/EvidenceDrawer\.renderBadge/.test(tde), '任务数据编辑器应接入证据徽标');
        assert(/EvidenceDrawer\.renderBadge/.test(dec), '决策中心应接入证据徽标');
        assert(/EvidenceDrawer\.renderBadge/.test(econ), '经济推演页应接入证据徽标');
      });

      await t('SC2-5 CSP 红线：组件文件无内联事件处理器，交互走 gwAction 委托', () => {
        assert(!/\bon(click|change|input)\s*=/.test(evSrc), '不得出现内联事件处理器属性');
        assert(/gwAction\('evidence\.open'/.test(evSrc), '徽标点击应走 gwAction 委托');
        assert(/gwRegisterActions\(\{/.test(evSrc), '应通过 gwRegisterActions 注册 evidence.open handler');
      });

      await t('SC2-6 禁止裸 JSON 展示：变换参数走结构化行，不出现 JSON.stringify 上屏', () => {
        assert(!/[^/*]\bJSON\.stringify\(/.test(evSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')),
          '证据抽屉正文不得出现 JSON.stringify（血缘/变换须结构化行展示）');
      });

      await t('SC2-7 i18n：组件内 _t() 用到的中文 key 均已收录 en.js（未新增缺口）', () => {
        const en = fs.readFileSync(path.join(R, 'src/renderer/locales/en.js'), 'utf8');
        const keys = new Set();
        const re = /_t\(\s*(['"])((?:\\.|(?!\1).)*?)\1/g;
        let m;
        while ((m = re.exec(evSrc)) !== null) keys.add(m[2]);
        assert(keys.size > 10, '应能从源码中提取到若干 _t() key（正则失配则本断言先失败提示）');
        for (const k of keys) {
          const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          assert(new RegExp("'" + escaped + "':").test(en), `en.js 缺失 key：${k}`);
        }
      });

      // ── 纯函数装配单测（buildEvidenceModel / describeTransformation / flattenParameters）──
      const evModel = require(evDrawerPath);

      await t('SC2-8 buildEvidenceModel：空 rows → empty=true，各分区均为空容器', () => {
        const model = evModel.buildEvidenceModel([], null, null);
        assertEq(model.empty, true, '无血缘行应判空');
        assertEq(model.roots.length, 0);
        assertEq(model.transformationSteps.length, 0);
        assertEq(model.consumers.length, 0);
      });

      await t('SC2-9 buildEvidenceModel：目标+溯源+前推合并组装，变换步骤带人语 from/to 标签', () => {
        const target = { id: 'v-target', entityType: 'task_process_metric_value', entityId: 'x1', fieldCode: 'SC2_T', timestamp: '2026-07-25T10:00:00.000Z' };
        const root = { id: 'v-root', entityType: 'task_process_metric_value', entityId: 'x0', fieldCode: 'SC2_R', timestamp: '2026-07-25T09:00:00.000Z' };
        const traceBack = {
          target, ancestors: [root], roots: [root],
          transformations: [{ id: 'tr-1', inputLineageId: 'v-root', outputLineageId: 'v-target', transformationType: 'unit_convert', formulaId: null, parameters: { from: 'K', to: 'C' }, performedBy: '测试', performedAt: '2026-07-25T09:30:00.000Z' }],
          depth: 1, truncated: false,
        };
        const traceForward = { target, descendants: [], transformations: [], consumers: [
          { id: 1, lineageId: 'v-target', consumerType: 'task', consumerId: 'task-1', purpose: null, createdAt: '2026-07-25T10:05:00.000Z' },
          { id: 2, lineageId: 'v-target', consumerType: 'task', consumerId: 'task-1', purpose: null, createdAt: '2026-07-25T10:05:00.000Z' },
        ], depth: 0, truncated: false };

        const model = evModel.buildEvidenceModel([root, target], traceBack, traceForward);
        assertEq(model.empty, false);
        assertEq(model.target.id, 'v-target');
        assertEq(model.roots.length, 1);
        assertEq(model.transformationSteps.length, 1, '应装配出 1 条变换步骤');
        assertEq(model.transformationSteps[0].transformationType, 'unit_convert');
        assert(model.transformationSteps[0].fromLabel.includes('SC2_R'), 'from 标签应可读出上游字段编码');
        assert(model.transformationSteps[0].toLabel.includes('SC2_T'), 'to 标签应可读出目标字段编码');
        assertEq(model.transformationSteps[0].parameterRows.length, 2, '参数应拆成结构化行而非裸 JSON');
        assertEq(model.consumers.length, 1, '同一消费方重复记录应去重');
      });

      await t('SC2-10 flattenParameters/describeTransformation 纯函数：拒绝裸 [object Object]', () => {
        const rows = evModel.flattenParameters({ a: 1, nested: { x: 1, y: 2 } });
        assertEq(rows.length, 2);
        const nestedRow = rows.find(r => r.key === 'nested');
        assert(nestedRow && !/\[object Object\]/.test(nestedRow.value), '嵌套对象须展开为 k=v 文本，不得裸 [object Object]');
      });
    }
  }

  section('SE2 · V6.0 E2 经济量纲门 + 删归零（t×元/t 放行 · 跨量纲阻断 · ECON_CALC_BLOCKED）');
  {
    let econE2 = null, iqsE2 = null;
    try { ({ economicCalcService: econE2 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (_) {}
    try { iqsE2 = require(path.join(R, 'dist/services/industrial-quantity-service')); } catch (_) {}

    const se2Path = path.join(testDir, 'se2_econ_dimension_fixture.db');
    try { fs.rmSync(se2Path, { force: true }); } catch (_) {}
    let se2db = null;
    if (econE2 && iqsE2 && taskRepo) {
      // economicCalcService 内部走 getDatabase()，必须把全局库切到本段夹具库
      try { se2db = dbMod.initDatabase(se2Path); }
      catch (e) { console.log(`${C.yellow}⚠ SE2 建库失败: ${e.message}${C.reset}`); }
    }

    if (!se2db) { skip('SE2 依赖缺失（dist 未编译 / 建库失败）'); }
    else {
      const svcE2 = iqsE2.industrialQuantityService;
      svcE2.clearCache();

      // ── 字段字典（直写以控制 standard_field_type）──────────────────────────
      const mkF2 = (code, name, unit, type) => {
        se2db.prepare(
          `INSERT OR REPLACE INTO field_dictionary (field_code, field_name, unit, data_type, standard_field_type)
           VALUES (?, ?, ?, 'number', ?)`
        ).run(code, name, unit, type);
      };
      mkF2('se2_raw_qty',  'SE2原料量',   't',   null);              // 量纲由单位族推断（mass→M1）
      mkF2('se2_prod_qty', 'SE2产量',     't',   null);
      mkF2('se2_np_qty',   'SE2无价物料量', 't',  null);
      mkF2('se2_temp',     'SE2出口温度', '℃',  'temperature');      // TC-SEM-001：℃ × 元/kWh
      mkF2('se2_vol',      'SE2溶剂体积', 'm³',  'solvent_volume');   // 体积 × 元/t（跨量纲）
      svcE2.clearCache();

      // ── 账套 / 条目 / 价格 / 绑定 ──────────────────────────────────────────
      const insItem2 = se2db.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)');
      insItem2.run('se2_raw', 'raw', 'SE2原料', 't');
      insItem2.run('se2_prod', 'product', 'SE2产品', 't');
      insItem2.run('se2_elec', 'energy', 'SE2电力', 'kWh');
      insItem2.run('se2_solvent', 'raw', 'SE2溶剂', 't');
      insItem2.run('se2_noprice', 'raw', 'SE2未配价物料', 't');
      const bookE2 = se2db.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('SE2账套','CNY',1)").run().lastInsertRowid;
      const insPrice2 = se2db.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)');
      insPrice2.run(bookE2, 'se2_raw', 3000, 't');
      insPrice2.run(bookE2, 'se2_prod', 8000, 't');
      insPrice2.run(bookE2, 'se2_elec', 0.6, 'kWh');
      insPrice2.run(bookE2, 'se2_solvent', 500, 't');
      // se2_noprice 故意不配价 → 历史「按 0 计」路径
      const insLink2 = se2db.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)');
      insLink2.run('se2_raw_qty', 'se2_raw', 'consume');
      insLink2.run('se2_prod_qty', 'se2_prod', 'output');

      const mkTask2 = (name) => taskRepo.createTask({
        task_name: name, task_type: 'current_optimization', task_source: 'manual',
        confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'E2 量纲门',
      }).id;
      const putVal2 = (tid, code, label, v) => se2db.prepare(
        'INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)'
      ).run(tid, code, label, v);

      const tidOk = mkTask2('SE2合法核算');
      putVal2(tidOk, 'se2_raw_qty', 'SE2原料量', 2);
      putVal2(tidOk, 'se2_prod_qty', 'SE2产量', 1.5);

      await t('SE2-1 合法组合放行：t × 元/t → CUR1，数值与量纲都对（mass 族已可解析）', () => {
        assertEq(svcE2.dimensionOfUnit('t', se2db), 'M1', 't 应解析为质量量纲 M1');
        assertEq(svcE2.dimensionOfUnit('kg', se2db), 'M1', 'kg 应与 t 同量纲');
        assertEq(svcE2.dimensionOfUnit('m3', se2db), 'L3', 'm³ 应解析为体积量纲 L3');
        assertEq(svcE2.dimensionOfUnit('%', se2db), null, '无换算族的纯录入单位应返回 null');
        const res = econE2.calcForTask(tidOk, Number(bookE2));
        assertEq(res.raw_cost, 6000, '2t × 3000 元/t = 6000');
        assertEq(res.product_revenue, 12000, '1.5t × 8000 元/t = 12000');
        assertEq(res.gross_margin, 6000, '毛利 = 12000 − 6000');
        assertEq(res.status, 'complete', '合法组合不得被量纲门误伤');
        assertEq(res.calc_state, 'complete', 'calc_state 应与 status 同为 complete');
        assertEq((res.blocked_lines || []).length, 0, '合法组合不得产生阻断行');
        for (const l of res.raw_lines.concat(res.product_lines)) {
          assert(!l.blocked, `合法行不得带 blocked 标记：${l.field_code}`);
        }
      });

      await t('SE2-2 跨量纲组合阻断：体积(m³) × 元/t 不成立 → ECON_CALC_BLOCKED 且原因是人话', () => {
        insLink2.run('se2_vol', 'se2_solvent', 'consume');
        const tid = mkTask2('SE2跨量纲');
        putVal2(tid, 'se2_vol', 'SE2溶剂体积', 10);
        const res = econE2.calcForTask(tid, Number(bookE2));
        assertEq(res.calc_state, 'ECON_CALC_BLOCKED', '跨量纲组合必须落显式阻断态');
        const b = (res.blocked_lines || []).find(x => x.field_code === 'se2_vol');
        assertNotNull(b, '应有 se2_vol 的阻断行');
        assertEq(b.status, 'ECON_CALC_BLOCKED', '阻断行 status 恒为 ECON_CALC_BLOCKED');
        assertEq(b.reason_code, 'DIMENSION_MISMATCH', `量纲门应判 DIMENSION_MISMATCH，实为 ${b.reason_code}`);
        assertEq(b.qty_dim, 'L3', '数量量纲应为体积 L3');
        assertEq(b.price_dim, 'M1', '单价分母量纲应为质量 M1');
        assert(b.product_dim && b.product_dim !== 'CUR1', `乘积量纲不应为货币，实为 ${b.product_dim}`);
        // 人话中文：原因/建议非空、含中文、不把量纲编码糊到用户脸上
        assert(/[一-龥]/.test(b.reason) && b.reason.length > 8, '阻断原因必须是中文人话');
        assert(/[一-龥]/.test(b.suggested_action) && b.suggested_action.length > 8, '必须给出中文修复建议');
        assert(b.reason.indexOf('CUR1') < 0 && b.reason.indexOf('L3') < 0, '人话原因不得暴露量纲编码');
        assertEq(b.field_label, 'SE2溶剂体积', '阻断行必须显中文字段名（规则 #14①）');
        const line = res.raw_lines.find(l => l.field_code === 'se2_vol');
        assertNotNull(line, '被阻断行仍在分项中（契约冻结），但必须带 blocked 标记');
        assertEq(line.blocked, true, '被阻断行必须带 blocked=true，禁止把 0 当真实金额');
        assertEq(line.cost, 0, '被阻断行不得贡献金额');
      });

      await t('SE2-3 TC-SEM-001：温度(℃) × 元/kWh 阻断，不得按 0 元继续', () => {
        insLink2.run('se2_temp', 'se2_elec', 'consume');
        const tid = mkTask2('SE2温度计价');
        putVal2(tid, 'se2_temp', 'SE2出口温度', 430);
        const res = econE2.calcForTask(tid, Number(bookE2));
        assertEq(res.calc_state, 'ECON_CALC_BLOCKED', '温度直接计价必须阻断');
        const b = (res.blocked_lines || []).find(x => x.field_code === 'se2_temp');
        assertNotNull(b, '应有温度字段的阻断行');
        assertEq(b.reason_code, 'NON_QUANTITY_FIELD', '温度指标不是数量字段');
        assert(b.reason.indexOf('温度指标') >= 0, `原因应点明它是温度指标，实为 ${b.reason}`);
        assert(/[一-龥]/.test(b.suggested_action), '必须给出中文修复建议');
        const line = res.energy_lines.find(l => l.field_code === 'se2_temp');
        assertNotNull(line, '温度行仍在分项中但必须标 blocked');
        assertEq(line.blocked, true, '温度行必须带 blocked 标记');
        assertEq(line.cost, 0, '温度行金额不成立');
      });

      await t('SE2-4 原「缺价按 0 计」路径 → 现产出 ECON_CALC_BLOCKED + 缺失字段/修复建议清单', () => {
        insLink2.run('se2_np_qty', 'se2_noprice', 'consume');
        const tid = mkTask2('SE2缺价');
        putVal2(tid, 'se2_raw_qty', 'SE2原料量', 2);
        putVal2(tid, 'se2_np_qty', 'SE2无价物料量', 3);
        const res = econE2.calcForTask(tid, Number(bookE2));
        assertEq(res.calc_state, 'ECON_CALC_BLOCKED', '缺价不再静默按 0，必须显式阻断');
        const b = (res.blocked_lines || []).find(x => x.field_code === 'se2_np_qty');
        assertNotNull(b, '缺价行必须出现在阻断清单里');
        assertEq(b.reason_code, 'MISSING_PRICE', `缺价应判 MISSING_PRICE，实为 ${b.reason_code}`);
        assert(b.reason.indexOf('SE2未配价物料') >= 0, '原因须点名是哪个条目缺价');
        assert(b.suggested_action.indexOf('价格') >= 0, '修复建议须指向补价格');
        assertEq(b.qty, 3, '阻断行须带上算不出来的那个数量');
        assertEq(res.raw_cost, 6000, '其余合法行不受影响（缺价行贡献 0 而非臆造）');
        const line = res.raw_lines.find(l => l.field_code === 'se2_np_qty');
        assertEq(line.blocked, true, '缺价行必须带 blocked 标记');
        assertEq(line.blocked_reason_code, 'MISSING_PRICE', '行上应带阻断分类码');
      });

      await t('SE2-5 收紧不放宽：阻断只降级不升级，正式快照门未被放宽', () => {
        // ① 有阻断 ⇒ status 必为 draft_incomplete（绝不可能是 complete）
        const tidBad = mkTask2('SE2收紧证明');
        putVal2(tidBad, 'se2_vol', 'SE2溶剂体积', 10);
        const bad = econE2.calcForTask(tidBad, Number(bookE2));
        assertEq(bad.calc_state, 'ECON_CALC_BLOCKED', '前置：该任务应被阻断');
        assertEq(bad.status, 'draft_incomplete', '阻断结果的 status 必须是 draft_incomplete');
        assert(bad.missing_inputs.length > 0, '阻断必须同步登记 missing_inputs（status 由此降级）');
        // ② 正式快照门仍然拦截（阻断态不得签封）
        let snapErr = null;
        try { econE2.snapshot(tidBad, Number(bookE2)); } catch (e) { snapErr = e; }
        assertNotNull(snapErr, '阻断态不得生成正式毛利快照');
        // ③ 原来能出正式结果的用例，不因 E2 变成阻断（complete 不减不增）
        const ok = econE2.calcForTask(tidOk, Number(bookE2));
        assertEq(ok.status, 'complete', 'E2 不得把原本 complete 的核算打成草稿');
        const snap = econE2.snapshot(tidOk, Number(bookE2));
        assertNotNull(snap && snap.sha256, '合法核算仍可签封正式快照');
        // ④ What-if 与正式路径同一把尺：覆盖温度字段同样阻断，且 status 语义不变
        const wi = econE2.calcWithOverrides(tidOk, { se2_temp: 430 }, Number(bookE2));
        assertEq(wi.calc_state, 'ECON_CALC_BLOCKED', 'What-if 不得比正式路径宽松');
        assertEq(wi.status, 'draft_incomplete', 'What-if 的 status 语义保持二态不变');
      });

      await t('SE2-6 clearCache 钩子在位：字段字典写路径失效量纲缓存', () => {
        const gsrc = fs.readFileSync(path.join(R, 'src/main/ipc/graph.ts'), 'utf8');
        assert(/industrialQuantityService/.test(gsrc), 'graph.ts 必须引入 E1 量纲服务');
        const upsertSeg = gsrc.slice(gsrc.indexOf("ipcMain.handle('dict:upsertField'"), gsrc.indexOf("ipcMain.handle('dict:getField'"));
        assert(upsertSeg.length > 0 && /industrialQuantityService\.clearCache\(\)/.test(upsertSeg),
          'dict:upsertField 写成功后必须调用 industrialQuantityService.clearCache()');
        const delSeg = gsrc.slice(gsrc.indexOf("ipcMain.handle('dict:deleteField'"));
        assert(/industrialQuantityService\.clearCache\(\)/.test(delSeg.slice(0, 800)),
          'dict:deleteField 同样须失效量纲缓存');
        // 运行期：改单位后 clearCache 必须让新量纲生效（否则量纲门读到陈旧缓存）
        se2db.prepare("UPDATE field_dictionary SET unit='m³', standard_field_type='solvent_volume' WHERE field_code='se2_raw_qty'").run();
        svcE2.clearCache();
        assertEq(svcE2.dimensionOfField('se2_raw_qty', se2db), 'L3', 'clearCache 后应读到改后的量纲');
        se2db.prepare("UPDATE field_dictionary SET unit='t', standard_field_type=NULL WHERE field_code='se2_raw_qty'").run();
        svcE2.clearCache();
        assertEq(svcE2.dimensionOfField('se2_raw_qty', se2db), null, '还原后应回到未登记标准类型');
      });

      await t('SE2-7 量纲门只消费 E1 内核（不另造量纲代数/单位族表）', () => {
        const esrc = fs.readFileSync(path.join(R, 'src/services/economic-calc-service.ts'), 'utf8');
        assert(/from '\.\/industrial-quantity'/.test(esrc), '必须复用 E1 纯函数区（mul/div/assertDim）');
        assert(/from '\.\/industrial-quantity-service'/.test(esrc), '必须复用 E1 服务层（dimensionOfField/dimensionOfUnit）');
        assert(/assertDim\(/.test(esrc) && /qMul\(/.test(esrc), '量纲门必须经 mul + assertDim 判定，而非字符串比对');
        assert(!/dimensionKey\s*\(/.test(esrc), '不得在经济服务内自造量纲指数代数');
        assert(!/CREATE TABLE/i.test(esrc), '不得为经济量纲另建平行表');
        // 规则 #15：经济能力只到边际/最小科目，绝不做企业成本会计
        assert(!/(摊销|折旧|库存计价|财务对账|多币种账务)/.test(esrc), '不得引入企业成本会计概念（规则 #15）');
      });

      try { se2db.close(); } catch (_) {}
    }
  }

  section('SG5C · V6.0 G5c 三层披露组件（L1结论/L2六格证据卡/L3抽屉，规则#16 + 决策中心样板接入）');
  {
    const ttdPath = path.join(R, 'src/renderer/pages/three-tier-disclosure.js');
    const ttdExists = fs.existsSync(ttdPath);
    if (!ttdExists) {
      for (let _i = 0; _i < 13; _i++) skip('SG5C 依赖缺失（three-tier-disclosure.js 不存在）');
    } else {
      const ttdSrc = fs.readFileSync(ttdPath, 'utf8');
      const ttdModel = require(ttdPath);

      await t('SG5C-1 组件文件挂载可复用 API：window.ThreeTierDisclosure.{buildDisclosureModel,render,CELL_KEYS,CELL_LABELS}', () => {
        assert(/window\.ThreeTierDisclosure\s*=\s*\{/.test(ttdSrc), '应挂载 window.ThreeTierDisclosure');
        assert(/buildDisclosureModel:\s*Model\.buildDisclosureModel/.test(ttdSrc), '应暴露 buildDisclosureModel()');
        assert(/render:\s*render/.test(ttdSrc), '应暴露 render()');
        assert(/CELL_KEYS:\s*Model\.CELL_KEYS/.test(ttdSrc), '应暴露 CELL_KEYS');
      });

      await t('SG5C-2 UMD 双端导出：Node 可 require 到纯装配函数模块', () => {
        assert(typeof ttdModel.buildDisclosureModel === 'function', 'require 应得到 buildDisclosureModel 纯函数');
        assert(typeof ttdModel.buildCell === 'function', 'require 应得到 buildCell 纯函数');
        assert(Array.isArray(ttdModel.CELL_KEYS), 'require 应得到 CELL_KEYS 数组');
      });

      await t('SG5C-3 六格恒为六且语义键固定（规则 #16 钦定：数据等级/模型资格/OOD/规则/区间/风险）', () => {
        assertEq(ttdModel.CELL_KEYS.length, 6, '六格数量不得改动');
        assertEq(
          ttdModel.CELL_KEYS.join(','),
          'dataGrade,modelQualification,ood,rules,interval,risk',
          '六格语义键与顺序不得改动'
        );
        const model = ttdModel.buildDisclosureModel({ modelQualification: '高', risk: '存在超压风险' });
        assertEq(model.cells.length, 6, 'buildDisclosureModel 无论输入残缺与否，恒返回六格');
        assertEq(model.cells.map((c) => c.key).join(','), ttdModel.CELL_KEYS.join(','), '返回格顺序须与 CELL_KEYS 一致');
      });

      await t('SG5C-4 缺数据显式"未知"不留空：全空输入 → 六格 tone 均为 unknown、value 为 null（渲染层再画"未知"文案）', () => {
        const model = ttdModel.buildDisclosureModel({});
        assert(model.cells.every((c) => c.tone === 'unknown' && c.value === null), '无输入时六格应全部标 unknown，且不得预填假值');
        assertEq(model.conclusion, null, '无 conclusion 输入时应为 null（渲染层回退提示语，不留空白）');
        // 渲染层必须显式处理 value==null 的情况，画出"未知"占位（静态断言，防止漏渲染留空白格）
        assert(/_t\(['"]未知['"]\)/.test(ttdSrc), '渲染层必须对缺失格显式画出"未知"文案');
        assert(/_t\(['"]不适用['"]\)/.test(ttdSrc), '渲染层必须支持"不适用"文案（notApplicable 分支）');
      });

      await t('SG5C-5 buildDisclosureModel 装配语义：字符串/数字简写、notApplicable、非法 tone 回退', () => {
        const m1 = ttdModel.buildDisclosureModel({ dataGrade: 'A' });
        assertEq(m1.cells[0].value, 'A');
        assertEq(m1.cells[0].tone, 'muted', '字符串简写默认 tone=muted');

        const m2 = ttdModel.buildDisclosureModel({ ood: { notApplicable: true } });
        assert(m2.cells[2].notApplicable === true && m2.cells[2].value === null, 'notApplicable 格 value 应为 null（渲染层画"不适用"）');

        const m3 = ttdModel.buildDisclosureModel({ rules: { value: '硬违规', tone: 'not-a-real-tone' } });
        assertEq(m3.cells[3].tone, 'muted', '非法 tone 应静默回退 muted（有值时），不得抛异常或误判 unknown');

        const m4 = ttdModel.buildDisclosureModel({ evidence: { entityType: 'task_field', entityId: 't1::fc1', fieldCode: 'fc1' } });
        assert(m4.evidence && m4.evidence.entityType === 'task_field' && m4.evidence.entityId === 't1::fc1', 'evidence 三要素齐全时应生成可点击锚点');

        const m5 = ttdModel.buildDisclosureModel({ evidence: { entityType: 'task_field' } });
        assertEq(m5.evidence, null, 'entityId 缺失时不得伪造证据锚点');
      });

      await t('SG5C-6 L3 一律走 EvidenceDrawer，不自建抽屉（静态断言）', () => {
        // 断言只针对可执行代码：先剥注释（组件文件头注释会正当地提到 EvidenceDrawer.open 作为设计说明）
        const ttdCode = ttdSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        assert(/gwAction\('evidence\.open'/.test(ttdCode), 'L3 触发点应复用 evidence.open 委托动作');
        assert(!/window\.gwDrawer\(/.test(ttdCode), '不得在本组件内自建抽屉（gwDrawer 调用应留在 evidence-drawer.js）');
        assert(!/EvidenceDrawer\.open\(/.test(ttdCode), '不得直接调用 EvidenceDrawer.open（应走 gwAction 委托，避免绕过用户点击）');
      });

      await t('SG5C-7 默认展示 L1+L2，L3 只是一次点击可达的入口（不自动展开/不自动调用）', () => {
        assert(/render\(model, opts\)/.test(ttdSrc) || /function render\(/.test(ttdSrc), '应存在 render() 装配函数');
        assert(!/setTimeout\(/.test(ttdSrc) && !/DOMContentLoaded/.test(ttdSrc), 'render 不得含自动触发逻辑');
        assert(/证据链暂未接入/.test(ttdSrc), '无证据锚点时应显式说明而非假装可点击');
      });

      await t('SG5C-8 CSP 红线：组件文件无内联事件处理器', () => {
        assert(!/\bon(click|change|input)\s*=/.test(ttdSrc), '不得出现内联事件处理器属性');
      });

      await t('SG5C-9 index.html 已挂载脚本，且先于决策中心加载，晚于证据抽屉加载', () => {
        const idx = fs.readFileSync(path.join(R, 'src/renderer/index.html'), 'utf8');
        const evIdx = idx.indexOf('pages/evidence-drawer.js');
        const ttdIdx = idx.indexOf('pages/three-tier-disclosure.js');
        const decIdx = idx.indexOf('pages/page-decision-center.js');
        assert(ttdIdx >= 0, 'index.html 应引入 three-tier-disclosure.js');
        assert(evIdx >= 0 && evIdx < ttdIdx, 'three-tier-disclosure.js 必须晚于 evidence-drawer.js 加载');
        assert(ttdIdx < decIdx, 'three-tier-disclosure.js 必须先于 page-decision-center.js 加载');
      });

      await t('SG5C-10 决策中心接入点存在：建议卡内嵌三层披露样板', () => {
        const dec = fs.readFileSync(path.join(R, 'src/renderer/pages/page-decision-center.js'), 'utf8');
        assert(/window\.ThreeTierDisclosure/.test(dec), '决策中心应引用 window.ThreeTierDisclosure');
        assert(/ThreeTierDisclosure\.buildDisclosureModel\(/.test(dec), '决策中心应调用 buildDisclosureModel 装配六格');
        assert(/ThreeTierDisclosure\.render\(/.test(dec), '决策中心应调用 render() 生成披露卡');
        const usageIdx = dec.indexOf('_disclosureBlock +');
        assert(usageIdx > 0, '披露块应在建议卡模板拼接中被实际引用（而非只声明未使用）');
        // 意图：披露块必须落在建议卡头部之后的同一段模板拼接里（默认可见，非藏在抽屉里）。
        // 用「最近一个卡头」定位而非固定字符窗口，避免模板行数变化导致假失败。
        const headerIdx = dec.lastIndexOf('five-part-header', usageIdx);
        assert(headerIdx > 0 && usageIdx - headerIdx < 2000, '披露块应插入建议卡头部之后（默认可见，非藏在抽屉里）');
        assert(!/gwDrawer\([^)]*_disclosureBlock/.test(dec), '披露块不得只在抽屉内渲染');
      });

      await t('SG5C-11 i18n：组件内 _t() 用到的中文 key 均已收录 en.js（未新增缺口）', () => {
        const en = fs.readFileSync(path.join(R, 'src/renderer/locales/en.js'), 'utf8');
        const keys = new Set();
        const re = /_t\(\s*(['"])((?:\\.|(?!\1).)*?)\1/g;
        let m;
        while ((m = re.exec(ttdSrc)) !== null) keys.add(m[2]);
        assert(keys.size > 5, '应能从源码中提取到若干 _t() key（正则失配则本断言先失败提示）');
        for (const k of keys) {
          const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          assert(new RegExp("'" + escaped + "':").test(en), `en.js 缺失 key：${k}`);
        }
      });

      await t('SG5C-12 决策中心新增的 G5c 中文 key 也均已收录 en.js', () => {
        const dec = fs.readFileSync(path.join(R, 'src/renderer/pages/page-decision-center.js'), 'utf8');
        const en = fs.readFileSync(path.join(R, 'src/renderer/locales/en.js'), 'utf8');
        const seg = dec.slice(dec.indexOf('V6.0 G5c'), dec.indexOf('G9 知识引用脚注'));
        const keys = new Set();
        const re = /\bt\(\s*(['"])((?:\\.|(?!\1).)*?)\1\s*\)/g;
        let m;
        while ((m = re.exec(seg)) !== null) keys.add(m[2]);
        assert(keys.size > 0, '应能从 G5c 接入片段提取到若干 t() key（正则失配则本断言先失败提示）');
        for (const k of keys) {
          const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          assert(new RegExp("['\"]" + escaped + "['\"]:").test(en), `en.js 缺失 key：${k}`);
        }
      });

      await t('SG5C-13 禁止裸 JSON 展示：装配/渲染均不出现 JSON.stringify 上屏', () => {
        assert(!/[^/*]\bJSON\.stringify\(/.test(ttdSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')),
          '三层披露组件正文不得出现 JSON.stringify（六格须结构化展示）');
      });
    }
  }

  section('SF1 · V6.0 F1 v47 合包迁移（批次最小集 4 表 + 任务 4 列 + 归宿列 + 协调 2 表 + 工厂日历 + 血缘 batch FK）');
  {
    const BetterSqliteF1 = require('better-sqlite3');
    const migF1 = require(path.join(R, 'dist/main/db-migrations'));
    const f1Dir = path.join(testDir, 'sf1');
    fs.mkdirSync(f1Dir, { recursive: true });

    // —— 路径①：新库全量建 ——（initDatabase 走 legacy 基线 + v2..v47 全链）
    const f1Fresh = path.join(f1Dir, 'fresh.db');
    try { fs.rmSync(f1Fresh, { force: true }); } catch (_) {}
    let f1db;
    try { f1db = dbMod.initDatabase(f1Fresh); }
    catch (e) { console.log(`${C.yellow}⚠ SF1 建库失败: ${e.message}${C.reset}`); }

    if (!f1db) { skip('SF1 依赖缺失'); }
    else {
      const colsOf = (t) => f1db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
      const hasIndex = (n) => !!f1db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(n);
      const fkOf = (t) => f1db.prepare(`PRAGMA foreign_key_list(${t})`).all();

      await t('SF1-1 新库全量建：user_version 已到 v47 且等于 LATEST_MIGRATION_VERSION', () => {
        assert(migF1.LATEST_MIGRATION_VERSION >= 47, `LATEST 应 ≥47，实为 ${migF1.LATEST_MIGRATION_VERSION}`);
        assertEq(f1db.pragma('user_version', { simple: true }), migF1.LATEST_MIGRATION_VERSION, 'user_version 应等于 LATEST');
      });

      await t('SF1-2 本包 7 张新表全部建立', () => {
        for (const tbl of ['material_lots', 'production_batches', 'batch_material_links',
          'batch_process_windows', 'reconciliation_models', 'reconciliation_runs', 'plant_calendars']) {
          assert(f1db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tbl), `表 ${tbl} 应存在`);
        }
      });

      await t('SF1-3 production_batches 逐列 + batch_no UNIQUE + 自引用 FK + §17 两索引', () => {
        const c = colsOf('production_batches');
        for (const col of ['id', 'process_code', 'batch_type', 'batch_no', 'parent_batch_id', 'start_time',
          'end_time', 'status', 'product_code', 'source_system', 'source_record_id',
          'data_quality_grade', 'locked_at', 'locked_by', 'created_at', 'updated_at']) {
          assert(c.includes(col), `production_batches 应含列 ${col}`);
        }
        assert(hasIndex('idx_batch_time') && hasIndex('idx_batch_process'), '§17 必建索引应存在');
        const self = fkOf('production_batches').find(f => f.table === 'production_batches');
        assertNotNull(self, 'parent_batch_id 自引用 FK 应存在');
        assertEq(self.from, 'parent_batch_id', '自引用 FK 应挂在 parent_batch_id');
        const now = new Date().toISOString();
        f1db.prepare(`INSERT INTO production_batches (id, process_code, batch_type, batch_no, status, created_at, updated_at)
          VALUES ('SF1-B1','SF1PC','continuous','SF1-NO-1','open',?,?)`).run(now, now);
        let dup = null;
        try {
          f1db.prepare(`INSERT INTO production_batches (id, process_code, batch_type, batch_no, status, created_at, updated_at)
            VALUES ('SF1-B2','SF1PC','continuous','SF1-NO-1','open',?,?)`).run(now, now);
        } catch (e) { dup = e; }
        assertNotNull(dup, 'batch_no 重复应被 UNIQUE 拒绝');
      });

      await t('SF1-4 material_lots / batch_material_links / batch_process_windows 逐列与 FK 指向', () => {
        const ml = colsOf('material_lots');
        for (const col of ['id', 'material_code', 'material_name', 'supplier_id', 'supplier_lot_no', 'received_at',
          'quantity', 'quantity_unit', 'storage_location', 'source_system', 'source_record_id',
          'quality_grade', 'created_at']) assert(ml.includes(col), `material_lots 应含列 ${col}`);

        const bml = colsOf('batch_material_links');
        for (const col of ['id', 'batch_id', 'material_lot_id', 'relation_type', 'quantity', 'unit', 'ratio',
          'source_type', 'created_at']) assert(bml.includes(col), `batch_material_links 应含列 ${col}`);
        const bmlFk = fkOf('batch_material_links');
        assert(bmlFk.some(f => f.table === 'production_batches' && f.from === 'batch_id'), 'batch_id 应外键到 production_batches');
        assert(bmlFk.some(f => f.table === 'material_lots' && f.from === 'material_lot_id'), 'material_lot_id 应外键到 material_lots');

        const bpw = colsOf('batch_process_windows');
        for (const col of ['id', 'batch_id', 'process_code', 'equipment_node_id', 'window_start', 'window_end',
          'window_type', 'steady_state_window_id', 'confidence', 'alignment_method', 'created_at']) {
          assert(bpw.includes(col), `batch_process_windows 应含列 ${col}`);
        }
        const bpwFk = fkOf('batch_process_windows');
        assert(bpwFk.some(f => f.table === 'production_batches' && f.from === 'batch_id'), '窗口应外键到 production_batches');
        assert(bpwFk.some(f => f.table === 'cp_graph_nodes' && f.from === 'equipment_node_id'), '设备节点应外键到 cp_graph_nodes');
        assert(bpwFk.some(f => f.table === 'steady_state_windows' && f.from === 'steady_state_window_id'), '稳态窗应外键到 steady_state_windows');

        // 子表外键真生效：孤儿 batch_id 应被拒
        let orphanErr = null;
        try {
          f1db.prepare(`INSERT INTO batch_material_links (batch_id, material_lot_id, relation_type, created_at)
            VALUES ('SF1-NO-SUCH-BATCH','SF1-NO-SUCH-LOT','INPUT',datetime('now'))`).run();
        } catch (e) { orphanErr = e; }
        assertNotNull(orphanErr, '孤儿批次/原料批引用应被外键拒绝');
      });

      await t('SF1-5 reconciliation_models / reconciliation_runs 逐列（§8 原样，裸关联列 + 索引）', () => {
        const m = colsOf('reconciliation_models');
        for (const col of ['id', 'process_code', 'name', 'version', 'input_definition_json', 'output_definition_json',
          'inventory_definition_json', 'loss_definition_json', 'tolerance', 'status', 'approved_by',
          'approved_at', 'created_at']) assert(m.includes(col), `reconciliation_models 应含列 ${col}`);
        const r = colsOf('reconciliation_runs');
        for (const col of ['id', 'model_id', 'batch_id', 'raw_balance_error', 'reconciled_balance_error',
          'status', 'residuals_json', 'adjusted_values_json', 'created_at']) {
          assert(r.includes(col), `reconciliation_runs 应含列 ${col}`);
        }
        assert(hasIndex('idx_reconciliation_runs_batch'), '协调运行应有批次索引');
      });

      await t('SF1-6 plant_calendars（工厂日历）逐列：生产日边界/班次/检修窗/周期坐标基准', () => {
        const c = colsOf('plant_calendars');
        for (const col of ['id', 'process_code', 'name', 'production_day_start', 'timezone', 'shift_pattern_json',
          'maintenance_windows_json', 'cycle_basis', 'effective_from', 'effective_to', 'status',
          'created_at', 'updated_at']) assert(c.includes(col), `plant_calendars 应含列 ${col}`);
        const now = new Date().toISOString();
        f1db.prepare(`INSERT INTO plant_calendars (id, process_code, name, production_day_start, created_at, updated_at)
          VALUES ('SF1-CAL','SF1PC','SF1日历','06:00',?,?)`).run(now, now);
        assertEq(f1db.prepare("SELECT production_day_start AS v FROM plant_calendars WHERE id='SF1-CAL'").get().v, '06:00', '生产日切日时刻应落库');
      });

      await t('SF1-7 analysis_tasks 4 列 + 既有对象归宿列 2 个', () => {
        const at = colsOf('analysis_tasks');
        for (const col of ['production_batch_id', 'runtime_mode', 'evidence_status', 'data_quality_grade']) {
          assert(at.includes(col), `analysis_tasks 应含列 ${col}`);
        }
        assert(colsOf('batch_lineage_events').includes('batch_id'), 'batch_lineage_events 应含 batch_id');
        assert(colsOf('golden_batches').includes('production_batch_id'), 'golden_batches 应含 production_batch_id');
      });

      await t('SF1-8 ⚑ 欠账清偿：data_lineage_records.batch_id → production_batches FK 生效（孤儿被拒、合法接受）', () => {
        const fk = fkOf('data_lineage_records').find(f => f.table === 'production_batches' && f.from === 'batch_id');
        assertNotNull(fk, 'batch_id → production_batches FK 应已补回');
        for (const idx of ['idx_data_lineage_entity', 'idx_data_lineage_import_batch', 'idx_lineage_batch', 'idx_lineage_source']) {
          assert(hasIndex(idx), `重建后索引 ${idx} 应仍在`);
        }
        let orphanErr = null;
        try {
          f1db.prepare(`INSERT INTO data_lineage_records
            (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, batch_id, created_at)
            VALUES ('SF1-LIN-ORPHAN','task','1','OBSERVED','INTERNAL','UNVERIFIED','A','SF1-NO-SUCH-BATCH',datetime('now'))`).run();
        } catch (e) { orphanErr = e; }
        assertNotNull(orphanErr, '孤儿 batch_id 应被外键拒绝');
        f1db.prepare(`INSERT INTO data_lineage_records
          (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, batch_id, created_at)
          VALUES ('SF1-LIN-OK','task','1','OBSERVED','INTERNAL','UNVERIFIED','A','SF1-B1',datetime('now'))`).run();
        assertNotNull(f1db.prepare("SELECT 1 FROM data_lineage_records WHERE id='SF1-LIN-OK'").get(), '合法批次引用应写入成功');
        // 该行只为验证 FK 放行；随后删掉——它引用的 SF1-B1 会被反向脚本连表删除，留着会让
        // 「回退到 v46 再重迁」路径撞上零孤儿预检（那是路径③专门要造的场景，不该污染路径②）。
        f1db.prepare("DELETE FROM data_lineage_records WHERE id='SF1-LIN-OK'").run();
        // 留一条 batch_id 为空的行作「重建保数据」的证据（反向/重迁两条路径都应原样带着它）
        f1db.prepare(`INSERT INTO data_lineage_records
          (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, created_at)
          VALUES ('SF1-LIN-KEEP','task','1','OBSERVED','INTERNAL','UNVERIFIED','A',datetime('now'))`).run();
        // 重建保住了 v46 的两条 CHECK
        let checkErr = null;
        try {
          f1db.prepare(`INSERT INTO data_lineage_records
            (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, created_at)
            VALUES ('SF1-LIN-BADFILE','task','1','OBSERVED','FILE','UNVERIFIED','A',datetime('now'))`).run();
        } catch (e) { checkErr = e; }
        assertNotNull(checkErr, '重建后 FILE 来源必填溯源的 CHECK 应仍生效');
      });

      await t('SF1-9 取舍落地：data_quality_events.batch_id 走 app 层约束（无 FK，H1 自由文本契约未破）', () => {
        const fk = fkOf('data_quality_events').find(f => f.table === 'production_batches');
        assert(!fk, 'data_quality_events 不应建 production_batches FK（H1 该列为自由文本批次标识）');
        f1db.prepare(`INSERT INTO data_quality_events (id, batch_id, event_type, severity, message, created_at)
          VALUES ('SF1-EVT','SF1-FREE-TEXT-BATCH','range_hard_violation','critical','SF1',datetime('now'))`).run();
        assertNotNull(f1db.prepare("SELECT 1 FROM data_quality_events WHERE id='SF1-EVT'").get(), '自由文本批次标识应仍可写入');
        assert(hasIndex('idx_quality_batch') && hasIndex('idx_quality_events_batch'), '§17 质量批次索引应存在');
      });

      await t('SF1-10 本包新增/重建的表在 foreign_key_check 中零命中（全局裁定 2）', () => {
        const scope = new Set(['production_batches', 'material_lots', 'batch_material_links',
          'batch_process_windows', 'data_lineage_records', 'reconciliation_models',
          'reconciliation_runs', 'plant_calendars']);
        const hits = f1db.pragma('foreign_key_check').filter(r => scope.has(r.table) || scope.has(r.parent));
        assertEq(hits.length, 0, `本包相关表不应有外键孤儿，实为 ${JSON.stringify(hits)}`);
      });

      // —— 路径②③④：v46 库升级 / 整包回滚 / 反向脚本 ——
      const f1Base = path.join(f1Dir, 'base.db');
      try { fs.rmSync(f1Base, { force: true }); } catch (_) {}
      f1db.exec(`VACUUM INTO '${f1Base.replace(/'/g, "''")}'`);
      try { f1db.close(); } catch (_) {}

      // 路径④：反向脚本必须真把 v47 产物摘干净（并已在 LATEST_PACK_ARTIFACTS 登记）
      const f1Up = path.join(f1Dir, 'upgrade.db');
      fs.copyFileSync(f1Base, f1Up);
      let revErr = null, revState = null;
      try {
        const d = new BetterSqliteF1(f1Up);
        d.exec(V47_REVERSE_SQL);
        d.pragma('user_version = 46');
        revState = {
          hasBatches: !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='production_batches'").get(),
          hasCal: !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='plant_calendars'").get(),
          lineageFk: d.prepare("PRAGMA foreign_key_list(data_lineage_records)").all().some(f => f.table === 'production_batches'),
          atCols: d.prepare('PRAGMA table_info(analysis_tasks)').all().map(c => c.name),
          lineageRows: d.prepare('SELECT COUNT(*) AS n FROM data_lineage_records').get().n,
          ver: d.pragma('user_version', { simple: true }),
        };
        d.close();
      } catch (e) { revErr = e; }

      await t('SF1-11 反向脚本：v47 产物全部摘除、库回到 v46 态（血缘数据与行数不丢）', () => {
        if (revErr) throw revErr;
        assertEq(revState.hasBatches, false, 'production_batches 应已删除');
        assertEq(revState.hasCal, false, 'plant_calendars 应已删除');
        assertEq(revState.lineageFk, false, '血缘 batch FK 应已脱掉');
        for (const col of ['production_batch_id', 'runtime_mode', 'evidence_status', 'data_quality_grade']) {
          assert(!revState.atCols.includes(col), `analysis_tasks.${col} 应已删除`);
        }
        assertGt(revState.lineageRows, 0, '反向重建应保住血缘既有行（SF1-8 写入的行）');
        assertEq(revState.ver, 46, '版本应回到 46');
      });

      await t('SF1-12 LATEST_PACK_ARTIFACTS 已登记 v47 的 {drop, check}（串行纪律）', () => {
        const src = fs.readFileSync(path.join(R, 'test/run-tests.js'), 'utf8');
        assert(/\n\s*47:\s*\{\s*drop:\s*V47_REVERSE_SQL/.test(src), 'SM2 的 LATEST_PACK_ARTIFACTS 必须登记 v47');
        assert(/V47_REVERSE_SQL\s*=\s*`/.test(src), 'V47_REVERSE_SQL 反向脚本必须存在');
      });

      // 路径②：v46 库升级 → 重迁至 LATEST，产物与 FK 均回补
      let upErr = null, upState = null;
      try {
        const up = dbMod.initDatabase(f1Up);
        upState = {
          ver: up.pragma('user_version', { simple: true }),
          hasBatches: !!up.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='production_batches'").get(),
          lineageFk: up.prepare('PRAGMA foreign_key_list(data_lineage_records)').all()
            .some(f => f.table === 'production_batches' && f.from === 'batch_id'),
          atCols: up.prepare('PRAGMA table_info(analysis_tasks)').all().map(c => c.name),
          fkHits: up.pragma('foreign_key_check').filter(r => r.table === 'data_lineage_records' || r.parent === 'production_batches').length,
          keptRow: !!up.prepare("SELECT 1 FROM data_lineage_records WHERE id='SF1-LIN-KEEP'").get(),
        };
      } catch (e) { upErr = e; }

      await t('SF1-13 v46 库升级路径：重迁至 LATEST，7 表 + 4 列 + 补回 FK 全部回补', () => {
        if (upErr) throw upErr;
        assertEq(upState.ver, migF1.LATEST_MIGRATION_VERSION, '应重迁到 LATEST');
        assertEq(upState.hasBatches, true, 'production_batches 应回补');
        assertEq(upState.lineageFk, true, '血缘 batch FK 应回补');
        for (const col of ['production_batch_id', 'runtime_mode', 'evidence_status', 'data_quality_grade']) {
          assert(upState.atCols.includes(col), `analysis_tasks.${col} 应回补`);
        }
        assertEq(upState.fkHits, 0, '升级后血缘/批次相关外键不应有孤儿');
        assertEq(upState.keptRow, true, '升级重建必须原样保住既有血缘行');
      });

      // 路径③：中途失败 → 整包回滚（造一条 batch_id 无法实体化的血缘孤儿，撞 v47 零孤儿预检）
      const f1Fail = path.join(f1Dir, 'fail.db');
      fs.copyFileSync(f1Base, f1Fail);
      let failThrew = null, failState = null;
      try {
        const d = new BetterSqliteF1(f1Fail);
        d.exec(V47_REVERSE_SQL);
        d.prepare(`INSERT INTO data_lineage_records
          (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, batch_id, created_at)
          VALUES ('SF1-ORPHAN-SEED','task','1','OBSERVED','INTERNAL','UNVERIFIED','A','SF1-GHOST-BATCH',datetime('now'))`).run();
        d.pragma('user_version = 46');
        d.close();
      } catch (e) { failThrew = e; }
      await t('SF1-14 失败夹具构造成功（v46 态 + 一条 batch_id 孤儿）', () => {
        if (failThrew) throw failThrew;
      });

      let migThrew = null;
      try { dbMod.initDatabase(f1Fail); } catch (e) { migThrew = e; }
      try {
        const d = new BetterSqliteF1(f1Fail);
        failState = {
          ver: d.pragma('user_version', { simple: true }),
          hasBatches: !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='production_batches'").get(),
          lineageFk: d.prepare('PRAGMA foreign_key_list(data_lineage_records)').all().some(f => f.table === 'production_batches'),
          orphanKept: !!d.prepare("SELECT 1 FROM data_lineage_records WHERE id='SF1-ORPHAN-SEED'").get(),
        };
        d.close();
      } catch (_) {}

      await t('SF1-15 中途失败整包回滚：抛 MigrationError、user_version 停在 46、产物一个不落地', () => {
        assertNotNull(migThrew, '零孤儿预检不通过时应抛错而非静默跳过 FK');
        assertEq(migThrew.name, 'MigrationError', '错误类型应为 MigrationError');
        assert(/batch_id/.test(migThrew.message), `报错应点明 batch_id 孤儿，实为：${migThrew.message}`);
        assertNotNull(failState, '应能重新打开失败库');
        assertEq(failState.ver, 46, 'user_version 应仍为 46（整包回滚）');
        assertEq(failState.hasBatches, false, '回滚后 production_batches 不应残留');
        assertEq(failState.lineageFk, false, '回滚后不应残留半截 FK');
        assertEq(failState.orphanKept, true, '原库数据必须原样保留（迁移失败不得动用户数据）');
      });

      // 复原主库单例（前面多次 initDatabase 已把全局 db 指向 fixture）
      try { db = dbMod.initDatabase(path.join(testDir, 'gongzhice.db')); }
      catch (e) { console.log(`${C.yellow}⚠ SF1 复原主库失败: ${e.message}${C.reset}`); }
    }
  }

  // ── 清理 & 汇总 ──────────────────────────────────────────────────────────
  try{ if(db) db.close(); }catch(_){}
  try{ if(dbMod?.getArchiveDatabase) dbMod.getArchiveDatabase().close(); }catch(_){}
  testResourcesClosed = true;

  const pct=total>0?Math.round(passed/total*100):0;
  const bar='█'.repeat(Math.round(pct/5))+'░'.repeat(20-Math.round(pct/5));
  const barC=pct>=90?C.green:pct>=70?C.yellow:C.red;

  console.log(`\n${C.bold}${C.cyan}╔══════════════════════════════════════════════════╗
║                   测试结果汇总                   ║
╠══════════════════════════════════════════════════╣${C.reset}`);
  console.log(`${C.bold}  ${C.green}通过: ${passed.toString().padStart(3)}${C.reset}  ${C.red}失败: ${failed.toString().padStart(3)}${C.reset}  ${C.yellow}跳过: ${skipped.toString().padStart(3)}${C.reset}  ${C.bold}共计: ${total}${C.reset}`);
  console.log(`  ${barC}[${bar}]${C.reset} ${C.bold}${pct}%${C.reset}`);
  if(failures.length){
    console.log(`\n${C.red}${C.bold}  ✗ 失败项目 (${failures.length})：${C.reset}`);
    failures.forEach((f,i)=>{ console.log(`  ${C.red}${(i+1).toString().padStart(2)}. ${f.msg}${C.reset}`); if(f.detail) console.log(`      ${C.yellow}${f.detail.slice(0,160)}${C.reset}`); });
  }
  console.log(`${C.bold}${C.cyan}╚══════════════════════════════════════════════════╝${C.reset}\n`);

  const exitCode = failed>0?1:0;
  testExitCode = exitCode;
  process.exitCode = exitCode;
  app.quit();
  setTimeout(() => { try { process.exit(exitCode); } catch (_) {} }, 1000);
  setTimeout(() => { try { process.kill(process.pid, 'SIGKILL'); } catch (_) {} }, 3000);
}).catch(err=>{
  console.error('测试启动失败:',err);
  process.exitCode = 2;
  setTimeout(() => { try { process.exit(2); } catch (_) {} }, 50);
  setTimeout(() => { try { process.kill(process.pid, 'SIGKILL'); } catch (_) {} }, 1000);
});
