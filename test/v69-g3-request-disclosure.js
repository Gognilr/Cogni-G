'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {app}=require('electron');
const root=path.resolve(__dirname,'..'),dir=process.env.G3_REQUEST_RUN_DIR || fs.mkdtempSync('E:/CogniG-scratch/v69-g3-request-');
app.setPath('userData',path.join(dir,'userData'));
app.whenReady().then(()=>{
  let database;
  try {
    process.env.COGNIG_RUNTIME_MODE='PRODUCTION';
    database=require(path.join(root,'dist/main/database'));const db=database.initDatabase(path.join(dir,'scope.db'));
    db.prepare("INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES('g3_request_a','请求工艺甲',1)").run();
    db.prepare(`INSERT INTO expert_experiences(experience_code,experience_title,experience_type,recommended_action,experience_body,owner_expert_name,enabled)
      VALUES('g3_unscoped_request','不应进入请求的空范围经验','parameter_control','空范围动作','空范围正文','合成专家',1)`).run();
    const task={id:1,task_type:'parameter_optimization',process_code:'g3_request_a',constraint_summary:'',expert_note:''};
    const detail={task,device_areas:[],process_stages:[],process_units:[],raw_material_metrics:[],process_metric_values:[],stage_result_values:[],product_result_values:[]};
    const knowledge=require(path.join(root,'dist/services/outbound/context-builders')).buildKnowledgeContext(task,detail);
    assert.equal(knowledge.excluded_unscoped_experience_count,1,'G3_REQUEST_DISCLOSES_UNSCOPED_EXCLUSION_COUNT');
    assert.match(knowledge.experience_scope_note,/未指定适用范围.*1.*条/,'G3_REQUEST_EXPLAINS_EXCLUSION_IN_CHINESE');
    assert.ok(!JSON.stringify(knowledge.matched_experiences).includes('空范围动作'),'G3_UNSCOPED_CONTENT_NOT_IN_REQUEST');
    const text=require(path.join(root,'dist/services/prompt-rendering-service')).promptRenderingService.buildKnowledgeContextFromDB(detail);
    assert.match(text.experiences,/未指定适用范围.*1.*条/,'G3_RENDERED_PROMPT_DISCLOSES_UNSCOPED_EXCLUSION');
    assert.ok(!text.experiences.includes('空范围动作'),'G3_UNSCOPED_CONTENT_NOT_IN_RENDERED_PROMPT');
    console.log('PASS G3_REQUEST_DISCLOSES_UNSCOPED_EXCLUSION_COUNT');
    console.log('PASS G3_REQUEST_EXPLAINS_EXCLUSION_IN_CHINESE');
    console.log('PASS G3_RENDERED_PROMPT_DISCLOSES_UNSCOPED_EXCLUSION');
    database.closeDatabase();app.exit(0);
  }catch(error){console.error('FAIL',error.stack||error);if(database)database.closeDatabase();app.exit(1);}
});
