'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const dir = fs.mkdtempSync(require('./helpers/qa-scratch')('E:/CogniG-scratch/history-egress-20261010-'));
app.setPath('userData', dir);
app.whenReady().then(async () => {
  let database;
  try {
    database = require('../dist/main/database');
    database.initDatabase(path.join(dir, 'fixture.db'));
    const db = database.getDatabase();
    const repo = require('../dist/repositories/task-repository').taskRepository;
    const rules = require('../dist/repositories/rule-repository').ruleRepository;
    const config = require('../dist/services/model-config-service').modelConfigService;
    const cdp = require('../dist/services/cdp-export-service').cdpExportService;
    const project = require('../dist/services/outbound/outbound-identity-projection');
    const create = (pc, name, status='draft') => {
      db.prepare('INSERT OR IGNORE INTO process_defs(process_code,process_name,is_builtin) VALUES(?,?,1)').run(pc, pc);
      const task = repo.createTask({ task_name: name, task_type: 'target_achievement', task_source: 'manual',
        confidentiality_level: 'normal', creator_name: '合成回归', target_summary: '仅合成测试' });
      db.prepare('UPDATE analysis_tasks SET process_code=?,task_status=? WHERE id=?').run(pc,status,task.id);
      return repo.getTaskById(task.id);
    };
    const task = create('hist_fcc','当前合成 FCC');
    const same = create('hist_fcc','历史客户自定义名称-HIST_SAME_988','archived');
    const other = create('hist_coke','历史异工艺名称-HIST_OTHER_988','archived');
    for (const source of [same, other]) rules.createExpertExperience({ experience_code: 'hist-exp-'+source.id,
      experience_title: source.id===same.id ? 'SAME_PROCESS_EXPERIENCE' : 'FOREIGN_PROCESS_EXPERIENCE',
      experience_type: 'tuning', applicable_goal_type: null, applicable_area_code: null, applicable_stage_code: null,
      applicable_unit_code: null, trigger_condition: null, recommended_action: '根据机理核对', forbidden_action: null,
      success_signal: null, risk_signal: null, experience_body: `来源任务: ${source.task_code} - ${source.task_name}`,
      owner_expert_name: '合成回归', enabled: true, source_task_id: source.id });
    for (const pc of ['hist_fcc','hist_coke']) {
      for (const category of ['process','product']) db.prepare(`INSERT INTO field_dictionary(field_code,field_name,process_code,field_category,data_type)
        VALUES(?,?,?,?, 'number')`).run(pc+'_'+category,pc+'_'+category,pc,category);
      db.prepare(`INSERT INTO quality_lag_configs(quality_field_code,process_field_code,lag_minutes_min,lag_minutes_max,aggregation,note,enabled)
        VALUES(?,?,0,60,'mean',?,1)`).run(pc+'_product',pc+'_process',pc+'_lag_marker');
    }
    db.prepare(`INSERT INTO task_product_result_values(task_id,field_code,field_name,actual_value_number)
      VALUES(?,'hist_fcc_product','合成质量',1)`).run(task.id);
    const area=Number(db.prepare(`INSERT INTO task_device_areas(task_id,area_code,area_name,area_index) VALUES(?,'HISTA','合成区',1)`).run(task.id).lastInsertRowid);
    const stage=Number(db.prepare(`INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index)
      VALUES(?,?,'HISTS','合成段',1)`).run(task.id,area).lastInsertRowid);
    const unit=Number(db.prepare(`INSERT INTO task_process_units(task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index)
      VALUES(?,?,'HISTU','合成设备','unit',1)`).run(task.id,stage).lastInsertRowid);
    db.prepare(`INSERT INTO task_process_metric_values(task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,is_external_send)
      VALUES(?,?,?,'hist_fcc_process','合成温度',300,1)`).run(task.id,stage,unit);
    for (const [code, scope, marker] of [
      ['hist-rule-same','hist_fcc_process','SAME_PROCESS_RULE'],
      ['hist-rule-other','hist_coke_process','FOREIGN_PROCESS_RULE'],
      ['hist-rule-global','*','GLOBAL_SAFETY_RULE'],
    ]) rules.createConstraintRule({rule_code:code,rule_name:marker,rule_type:'parameter_limit',
      target_scope_type:scope==='*'?'global':'metric',target_scope_code:scope,
      trigger_expression:'合成范围',lower_bound:0,upper_bound:1000,priority_level:'high',
      hit_action:'warn',rule_description:marker,enabled:true});
    const detail=require('../dist/repositories/process-repository').processRepository.getTaskDetail(task.id);
    const insertNegative=db.prepare(`INSERT INTO recommendations(task_id,recommendation_code,recommendation_type,
      goal_type,goal_text,action_target_type,action_target_code,action_target_name,action_direction,expert_decision_status)
      VALUES(?,?,'parameter_adjustment','quality','合成回归','metric',?,?,'increase','rejected')`);
    for (const [source,field] of [[same,'hist_fcc_process'],[other,'hist_coke_process'],[other,'hist_fcc_process'],[same,'hist_fcc_unused']]) {
      for(let i=0;i<3;i++) insertNegative.run(source.id,`NEG-${source.id}-${field}-${i}`,field,field);
    }
    const builder=require('../dist/services/task-context-builder').taskContextBuilder;
    const negative=builder.build(detail).negative_experience_summary || [];
    assert.deepStrictEqual(negative,[
      '字段 hist_fcc_process 升高 ← 历史驳回率 100%（3/3次），建议规避此方向调整',
    ],'HIST-NEGATIVE_SCOPE：仅统计同工艺且当前任务使用字段；异工艺共享字段不得污染分母');
    const unbound=builder.build({...detail,task:{...detail.task,process_code:null}});
    assert.ok(!unbound.negative_experience_summary,'HIST-NEGATIVE_SCOPE：无工艺归属不得退回全库统计');
    const knowledge=require('../dist/services/outbound/context-builders').buildKnowledgeContext(task,detail);
    const knowledgeText=JSON.stringify(knowledge);
    assert.ok(knowledgeText.includes('SAME_PROCESS_RULE'),'HIST-RULE_SCOPE：同任务字段规则必须保留');
    assert.ok(knowledgeText.includes('GLOBAL_SAFETY_RULE'),'HIST-RULE_SCOPE：平台安全网必须保留');
    assert.ok(!knowledgeText.includes('FOREIGN_PROCESS_RULE'),'HIST-RULE_SCOPE：在线知识上下文不得混入异工艺字段规则');
    config.saveProvider({ id:'history-stub',name:'合成桩',provider_type:'cloud',vendor:'custom',
      endpoint_url:'https://example.invalid/v1/chat/completions',model_name:'stub',enabled:true });
    db.prepare(`INSERT INTO prompt_templates(template_code,template_name,task_type,is_default,active_version_no,enabled)
      VALUES('HIST_TPL','合成模板','target_achievement',1,'1',1)`).run();
    db.prepare(`INSERT INTO prompt_template_versions(template_code,version_no,role_prompt,task_prompt,data_prompt,reasoning_prompt,output_prompt,created_by)
      VALUES('HIST_TPL','1','合成角色','合成任务','{{knowledge_context}}','机理','JSON','test')`).run();
    db.prepare('UPDATE analysis_tasks SET outbound_permission=1 WHERE id=?').run(task.id);
    const classify = db.prepare("INSERT INTO field_classification(field_code,classification,external_send_allowed) VALUES(?,'B',1)");
    for (const code of ['hist_fcc_process', 'hist_fcc_product']) classify.run(code);
    require('./helpers/outbound-preview-fixture').installOutboundPreviewFixture(require('../dist/main/outbound-preview-approval'));
    const exported = await cdp.exportTaskToPath(task.id,path.join(dir,'history.cdp'),{},'合成回归');
    const pkg = require('../CdpGateway/dist/main/cdp-core').parseCdpFile(exported.filePath);
    const serialized = JSON.stringify(pkg);
    assert.ok(serialized.includes('SAME_PROCESS_EXPERIENCE'),'应保留同工艺历史经验');
    assert.ok(serialized.includes('hist_fcc_lag_marker'),'应保留本任务字段的时滞策略');
    const failures=[];
    if(serialized.includes('FOREIGN_PROCESS_EXPERIENCE')) failures.push('HIST-PROCESS: 异工艺经验串入');
    if(serialized.includes('hist_coke_lag_marker')) failures.push('HIST-LAG: 异工艺时滞策略串入');
    const tasks=db.prepare('SELECT task_code,task_name FROM analysis_tasks').all();
    for(const row of tasks) for(const value of [row.task_code,row.task_name]) {
      if(serialized.includes(value)) failures.push('HIST-IDENTITY: '+value);
    }
    const mappings=project.listOutboundIdentityMappings(task.id);
    assert.ok(mappings.some(m=>m.local_value===task.task_code));
    for (const row of tasks) for (const value of [row.task_code, row.task_name]) {
      assert.ok(mappings.some(m=>m.local_value===value),'历史任务标识必须出现在映射清单：'+value);
    }
    assert.deepStrictEqual(failures,[],failures.join('\n'));
    console.log('PASS HIST-PROCESS / HIST-LAG / HIST-IDENTITY：真实导出零历史任务标识，保留同工艺经验');
  } finally { if(database)database.closeDatabase(); }
  app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
