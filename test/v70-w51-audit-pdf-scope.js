'use strict';
// Q207-A: render calls only. No PDF file, live database, printer, fonts or registration.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const ts = require('typescript'), fs = require('node:fs'), path = require('node:path');
const Database = require('better-sqlite3');

const source = fs.readFileSync(path.join(__dirname, '..', 'src/services/audit-pdf-service.ts'), 'utf8');
const compiled = ts.transpileModule(source, {fileName:'audit-pdf-service.ts',reportDiagnostics:true,
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}});
assert.deepEqual(compiled.diagnostics, []);

const repoSource = fs.readFileSync(path.join(__dirname, '..', 'src/repositories/audit-repository.ts'), 'utf8');
const repoJs = ts.transpileModule(repoSource, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

async function render(language, options = {}) {
  const archive = new Database(':memory:');
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE audit_logs(id INTEGER PRIMARY KEY,action_target_type,action_target_id,action_code,operator_name,detail_json,created_at,action_target_uuid,prev_hash,entry_hash);
      CREATE TABLE external_call_audits(task_id,request_id,endpoint_name,call_status,http_status,duration_ms,error_message,created_at);
      CREATE TABLE recommendations(id INTEGER PRIMARY KEY,task_id,recommendation_code,action_target_name,action_direction,confidence_level,expert_decision_status,created_at);
      CREATE TABLE rule_check_logs(id INTEGER PRIMARY KEY,task_id,check_stage,passed,determinate,summary,checked_at);`);
    const add = db.prepare("INSERT INTO audit_logs VALUES(NULL,?,?,?,'Reviewer',?,'2026-02-01 15:06:34',NULL,NULL,NULL)");
    add.run('task',7,'OUT_OF_SCOPE','UNREAD_TASK');
    add.run('analysis_task',8,'OTHER_ID','UNREAD_OTHER');
    if (options.entries) {
      add.run('analysis_task',7,'TASK_CREATED','x'.repeat(59)+'🌱UNREAD_LONG');
      add.run('analysis_task',7,'TASK_SUBMITTED',JSON.stringify({ok:true}));
    }
    db.prepare("INSERT INTO external_call_audits VALUES(7,'r1',?,'failed',500,0,?,'2026-02-01 15:06:34')").run(
      'd'.repeat(60)+'UNREAD_ENDPOINT','e'.repeat(100)+'UNREAD_MESSAGE');
    db.prepare("INSERT INTO recommendations VALUES(1,7,'R1',?,'hold','high','partially_accepted','2026-02-01 15:06:34')").run(
      'y'.repeat(18)+'UNREAD_NAME');
    if (options.timeline) {
      // UTC December 31, 16:06:34 = January 1, 00:06:34 +08:00.
      db.exec(`UPDATE audit_logs SET created_at='2026-12-31 16:06:34';
        UPDATE external_call_audits SET created_at='2027-01-01T00:06:34+08:00';
        INSERT INTO rule_check_logs VALUES (1,7,'review',0,0,'pending','2026-12-31T16:06:34.000Z'),
          (2,7,'review',0,0,'pending','2026-02-30 12:00:00'),
          (3,7,'review',0,0,'pending','unknown');`);
    }
    if (!options.brokenArchive) {
      archive.exec(`CREATE TABLE archived_audit_logs(id INTEGER PRIMARY KEY,action_target_type,action_target_id,
        action_code,operator_name,detail_json,created_at,action_target_uuid,prev_hash,entry_hash)`);
      if (options.history) {
        db.exec('UPDATE audit_logs SET id=id+10');
        archive.exec(`INSERT INTO archived_audit_logs VALUES
          (2,'analysis_task',7,'ARCHIVE_A','A',NULL,'2026-02-01 15:06:34',NULL,NULL,NULL),
          (3,'analysis_task',7,'ARCHIVE_B','B',NULL,'2026-02-01 15:06:34',NULL,NULL,NULL),
          (4,'analysis_task',8,'UNREAD_ALT','C',NULL,'2026-02-01 15:06:34',NULL,NULL,NULL),
          (5,'task',7,'UNREAD_TYPE','D',NULL,'2026-02-01 15:06:34',NULL,NULL,NULL)`);
        if (options.archiveOnly) db.exec('DELETE FROM audit_logs');
        else archive.exec("INSERT INTO archived_audit_logs VALUES (13,'analysis_task',7,'UNREAD_COPY','E',NULL,'2026-02-01 15:06:34',NULL,NULL,NULL)");
      }
    }
    db.pragma('query_only=ON');
    archive.pragma('query_only=ON');
    const handles = {getDatabase:()=>db,getArchiveDatabase:()=>archive};
    const repo = {};
    new Function('require','exports',repoJs)(key=>{
      if (key==='../main/database') return handles;
      assert.equal(key,'../shared/enums');return {TaskType:{}};
    },repo);
    const listed = options.brokenArchive ? [] : repo.auditRepository.listAuditLogsByTask(7).map(a=>a.action_code);
    const calls = [], stream = new EventEmitter();
    let streams = 0;
    class PdfSpy extends EventEmitter {
      constructor() { super(); this.x=50;this.y=50;this.page={width:595,height:842}; }
      registerFont(){return this;} font(){return this;} fontSize(){return this;} fill(){return this;}
      fillOpacity(){return this;} save(){return this;} restore(){return this;} rotate(){return this;}
      moveTo(){return this;} lineTo(){return this;} stroke(){return this;}
      moveDown(){this.y+=8;return this;} pipe(s){assert.equal(s,stream);return s;}
      addPage(){this.x=50;this.y=50;this.emit('pageAdded');return this;}
      text(value,...args) {
        const opts = args.at(-1);
        calls.push({value:String(value),x:this.x,y:this.y,width:opts && opts.width});
        if (typeof args[0]==='number') this.x=args[0];
        if (typeof args[1]==='number') this.y=args[1];
        this.y+=12;return this;
      }
      end(){queueMicrotask(()=>stream.emit('finish'));}
    }
    const imports = {
      fs:{existsSync:()=>true,createWriteStream:()=>{streams++;return stream;}},path,os:{},
      '../main/database':handles,'../repositories/audit-repository':repo,
      '../repositories/task-repository':{taskRepository:{getTaskById:id=>id===7?{
        task_code:'S7',task_name:'Synthetic',task_type:'current_optimization',task_status:'draft',creator_name:'Author'}:null}},
      './economic-calc-service':{},'./pdf-font':{resolveCjkFont:()=>options.noFont?null:{regular:'a',bold:'b'},CJK_FONT_MISSING_ERROR:'no font'},
      '../shared/economics-flag':{isEconomicsEnabled:()=>false},pdfkit:PdfSpy,electron:{app:{getPath:()=>'/fixture'}}
    };
    const out = {};
    new Function('require','exports',compiled.outputText)(key=>{
      assert(Object.hasOwn(imports,key),'Unexpected import '+key);return imports[key];
    },out);
    const result = await out.auditPdfService.exportTaskAuditPdf(7,undefined,'Operator',undefined,language);
    if (options.brokenArchive) {
      assert.equal(result.success,false,'must not silently export just the main database');
      assert.equal(streams,0);return;
    }
    assert.equal(result.success,!options.noFont,result.error);
    assert.equal(streams,options.noFont?0:1);
    return {listed,calls,body:calls.map(x=>x.value).join('\n')};
  } finally { db.close(); archive.close(); }
}
(async()=>{
  let failed=0, count=0;
  for (const lang of ['zh','en']){
    const en = lang==='en';
    const full=await render(lang,{entries:true}),empty=await render(lang),blocked=await render(lang,{noFont:true});
    function probe(name,ok){count++;if(!ok){console.error('FAIL',lang,name);failed++;}}
    for (const archiveOnly of [false,true]) {
      const sample = await render(lang,{entries:true,history:true,archiveOnly});
      const expected = ['ARCHIVE_A','ARCHIVE_B',...(archiveOnly?[]:['TASK_CREATED','TASK_SUBMITTED'])];
      const actions = sample.calls.map(c=>/^#\d+  (?:Action|操作代码): (.+)$/.exec(c.value)?.[1]).filter(Boolean);
      assert.deepEqual(sample.listed.slice().reverse(),expected);
      probe('main/archive order, overlap and scope '+archiveOnly,JSON.stringify(actions)===JSON.stringify(expected) &&
        !sample.body.includes('UNREAD') && sample.body.includes((en?'Audit entries shown (analysis_task): ':'本报告列出的分析任务审计条数: ')+expected.length));
    }
    const timeline = await render(lang,{entries:true,timeline:true});
    const local = new Intl.DateTimeFormat(en?'en-US':'zh-CN', {
      year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit',
      second:'2-digit', hourCycle:'h23', timeZoneName:'longOffset'
    }).format(new Date(Date.UTC(2026,11,31,16,6,34)));
    const lines = timeline.calls.map(c=>c.value);
    const clock = en?'Time: ':'时间: ';
    probe('same local instant for both actions, external call and rule check',
      lines.filter(v=>v.endsWith(clock+local)).length===4);
    probe('cover identifies local offset',lines.some(v=>v.startsWith(en?'Generated at: ':'报告生成时间: ')&&v.includes('GMT')));
    probe('invalid and impossible times unavailable',lines.filter(v=>v.endsWith(clock+'—')).length===2);
    probe('scope',full.body.includes(en?'analysis_task entries only':'仅列分析任务（analysis_task）') &&
      empty.body.includes(en?'No entries in this scope':'上述范围内暂无记录'));
    probe('same limits and fields',!full.body.includes('UNREAD') && !empty.body.includes('UNREAD') &&
      full.body.includes('TASK_CREATED') && full.body.includes('TASK_SUBMITTED') && full.body.includes('{"ok":true}'));
    probe('four explicit truncations',full.body.split(en?'[truncated]':'〔已截断〕').length===5 && !/[\uD800-\uDFFF]/.test(full.body));
    probe('positive widths',full.calls.every(x=>x.width==null||x.width>0));
    const headings=full.calls.filter(x=>/^(Section [1234]|第[一二三四]节)/.test(x.value));
    probe('watermark restores cursor',headings.length===4&&headings.every(x=>x.x===50&&x.y===50));
    probe('statistics',full.body.includes(en?'Audit entries shown (analysis_task): 2':'本报告列出的分析任务审计条数: 2') &&
      full.body.includes(en?'Accepted (including partial): 1':'已采纳建议（含部分采纳）: 1'));
    probe('draft label and missing font',full.body.includes(en?'DRAFT / NOT FORMAL':'草稿 / 非正式')&&!blocked.calls.length);
  }
  for (const lang of ['zh','en']) await render(lang,{entries:true,brokenArchive:true});
  console.log('Q207-A audit PDF display',count-failed,'/',count); if (failed) process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1;});
