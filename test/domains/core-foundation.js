'use strict';

/**
 * S0-S13 基础域。所有输出与计数函数由主运行器注入，保持全套件语义。
 */
async function run(ctx) {
  const {
    R, testDir, path, fs, crypto, C,
    section, t, ok, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
    db, dbMod, runManifestSvc, settingsRepo, taskRepo, processRepo, recommendRepo,
    ruleRepo, auditRepo, graphRepo, graphRag, archiveSvc,
  } = ctx;

  // ══ S0 日志目录韧性 ═══════════════════════════════════════════════════════
  section('S0  日志目录韧性');
  await t('app.log 首次写入自动创建 userData/logs 目录和文件', ()=>{
    const { makeLogger } = require(path.join(R, 'dist', 'main', 'logger'));
    makeLogger('Test/LogDirectory').info('日志目录创建回归测试');
    const appLog = path.join(testDir, 'logs', 'app.log');
    assert(fs.existsSync(appLog), 'app.log 应在首次写入时自动创建');
  });
  await t('迁盘后在新数据目录重建日志，停写期间的日志继续落盘', async () => {
    const { makeLogger, closeLogStream, resumeLogStream } = require(path.join(R, 'dist', 'main', 'logger'));
    const moved = path.join(testDir, '迁盘日志夹具');
    const marker = 'log relocation fixture';
    await closeLogStream();
    try {
      makeLogger('Test/LogDirectory').info(marker);
      resumeLogStream(moved);
      await closeLogStream();
      const nextLog = path.join(moved, 'logs', 'app.log');
      assert(fs.readFileSync(nextLog, 'utf8').includes(marker), '迁盘期间缓存的日志必须出现在新目录');
    } finally {
      resumeLogStream();
    }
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
      const r=ruleRepo.createExpertExperience({ experience_code:'EXP_TEST_001', experience_title:'温度调节经验', experience_type:'parameter_control', applicability_scope:'ALL', applicable_process_code:null, recommended_action:'将反应温度控制在85-90℃', experience_body:'反应温度控制在85-90℃时收率最高', owner_expert_name:'测试专家', enabled:true });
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

  return { existingTables, taskIds, tid0 };
}

module.exports = { run };
