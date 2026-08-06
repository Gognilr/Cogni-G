'use strict';

/**
 * 全量回归套件的任务生命周期域（S14–S19）。
 *
 * 该域只接收主运行器注入的依赖与断言辅助函数；计数器、失败收集和
 * skip 的在线 ML 语义仍由 run-tests.js 的原始闭包负责，避免拆分后
 * 产生第二套测试统计或改变 exit 语义。
 */
async function run(ctx) {
  const {
    C, section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
    db, taskRepo, processRepo, recommendRepo, stateMachine, licenseSvc,
    promptRepo, limitsRepo,
  } = ctx;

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
}

module.exports = { run };
