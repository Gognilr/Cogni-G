'use strict';
// After tsc: node test/v70-w51-audit-snapshot.js. Synthetic WAL files only.
// Actual handlers, session/authorization, archive maintenance, repository, PDFKit and registry.
// Substitute the Electron transport, chooser and app paths, not permission decisions.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const Module = require('node:module'), Database = require('better-sqlite3');
const PDFDocument = require('pdfkit');

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'cg-audit-snapshot-'));
  const output = path.join(dir, 'report.pdf');
  const handlers = new Map();
  const load = Module._load, text = PDFDocument.prototype.text;
  let database, writerHandle, reader, archive, beforeSave, dialogs = 0, lines = [], onRead;
  const electron = {
    app:{isPackaged:true,getPath:()=>dir,getAppPath:()=>process.cwd(),on(){}},
    ipcMain:{handle:(name,fn)=>handlers.set(name,fn),on(){}},
    BrowserWindow:{getAllWindows:()=>[]}, Notification:{isSupported:()=>false},
    dialog:{showSaveDialog:async()=>{
      dialogs++;
      return beforeSave?.() || {canceled:false,filePath:output};
    }}
  };
  Module._load = function(id) { return id==='electron' ? electron : load.apply(this,arguments); };
  try {
    database = require('../dist/main/database');
    const writer = database.createSeedDeliveryDatabase(database.getDatabasePath());
    const {auditRepository:repo} = require('../dist/repositories/audit-repository');
    const {taskRepository:tasks} = require('../dist/repositories/task-repository');
    const {archiveMaintenanceService:maintenance} = require('../dist/services/archive-maintenance-service');
    const {reportRegistryService:registry} = require('../dist/services/report-registry-service');
    const {setCurrentUser, createIpcContext} = require('../dist/main/ipc-context');
    const ctx = createIpcContext();
    require('../dist/main/ipc/audit').registerAuditHandlers(ctx);
    const account = (id,role='operator') => ({id,role,display_name:'User'+id,username:'Login'+id});
    const owner = account(5), other = account(6), admin = account(7,'admin');
    const call = (name,...args) => handlers.get('audit:'+name)({},...args);
    const save = () => call('exportPdf',777,dir,'FORGED','en');
    const list = () => call('listAuditLogsByTask',777).map(r=>r.action_code);
    const denied = e => e.errorCode==='ENTITY_ACCESS_DENIED';
    const audit = (action_code,action_target_type='analysis_task',action_target_id=777) =>
      database.appendChainedAuditRow(writer,{action_code,action_target_type,action_target_id,
        operator_name:'Synthetic',created_at:'2000-01-01 00:00:00'});
    writer.exec(`INSERT INTO analysis_tasks(id,task_code,task_name,task_type,creator_name,creator_user_id,target_summary)
        VALUES(777,'T777','TitleA','quality_opt','User5',5,'synthetic');
      INSERT INTO external_call_audits(task_id,request_id,endpoint_name,request_payload_hash,call_status)
        VALUES(777,'CallA','test','test','success');
      INSERT INTO recommendations(task_id,recommendation_code,recommendation_type,goal_type,goal_text,
          action_target_type,action_target_code,action_target_name,action_direction)
        VALUES(777,'RecA','test','test','test','test','test','test','hold');
      INSERT INTO rule_check_logs(task_id,check_stage,summary,determinate,passed) VALUES(777,'check','RuleA',1,1);`);

    // Reopen a genuine pre-chain archive file. Preserve legacy rows verbatim, no forged hashes.
    const old = new Database(database.getArchiveDatabasePath());
    try {
      old.exec(`CREATE TABLE archived_audit_logs(id INTEGER PRIMARY KEY,action_code TEXT,action_target_type TEXT,
        action_target_id INTEGER,operator_name TEXT,detail_json TEXT,created_at TEXT,archived_at TEXT DEFAULT CURRENT_TIMESTAMP);
        INSERT INTO archived_audit_logs VALUES
          (1,'Legacy','analysis_task',777,'Old',NULL,'2000-01-01',CURRENT_TIMESTAMP),
          (2,'LAB_REPORT_WRITE_TASK','task',777,'Old',NULL,'2000-01-01',CURRENT_TIMESTAMP),
          (3,'HiddenType','recommendation',777,'Old',NULL,'2000-01-01',CURRENT_TIMESTAMP),
          (4,'HiddenId','analysis_task',778,'Old',NULL,'2000-01-01',CURRENT_TIMESTAMP)`);
      // Model the old empty AUTOINCREMENT ledger after four rows were moved.
      writer.exec("INSERT INTO sqlite_sequence(name,seq) VALUES('audit_logs',4)");
    } finally { old.close(); }
    archive = database.getArchiveDatabase();
    assert.equal(repo.getArchiveVerificationReport().status,'legacy_unverifiable');
    const checkLegacy = () => assert.deepEqual(archive.prepare("SELECT prev_hash,entry_hash,action_target_uuid FROM archived_audit_logs WHERE action_code='Legacy'").get(),
      {prev_hash:null,entry_hash:null,action_target_uuid:null});
    checkLegacy();
    setCurrentUser(owner);
    assert.deepEqual(list(),['Legacy']);
    console.log('PASS legacy archive opened and labeled unverifiable; other task, category and task audit omitted');

    // Force a second WAL writer between the cutoff read and the matching row read.
    writerHandle = database.getDatabase;
    reader = new Database(writer.name,{readonly:true,verbose:sql=>{
      if (onRead && /\bFROM\s+audit_logs\b/i.test(sql) && /\baction_target_type\b/i.test(sql)) {
        const operation = onRead; onRead = null;
        database.getDatabase = writerHandle;
        try { operation(); } finally { database.getDatabase = () => reader; }
      }
    }});
    reader.pragma('query_only = ON');
    const moving = audit('Moving');
    database.getDatabase = () => reader;
    onRead = () => assert.equal(maintenance.archiveOldAuditLogs().archived,1);
    const first = list();
    assert.equal(onRead,null);
    assert.equal(archive.prepare('SELECT id FROM archived_audit_logs WHERE id=?').pluck().get(moving.id),moving.id);
    assert.deepEqual(list(),['Moving','Legacy']);
    onRead = () => {
      audit('Later');
      assert.equal(maintenance.archiveOldAuditLogs().archived,1);
    };
    const second = list();
    assert.equal(onRead,null);
    assert.deepEqual(list(),['Later','Moving','Legacy']);
    console.log('WAL transfer / empty main + later transfer:',first,second);
    database.getDatabase = writerHandle;
    const oldId = registry.register('<p>synthetic</p>','pdf',{userId:5,name:'User5'});
    const bytes = Buffer.from('synthetic previous artifact');
    registry.recordArtifact(oldId,bytes);
    const previous = registry.verifyArtifact(bytes);
    assert.equal(previous.report.entity_type,'system_report');
    assert.equal(previous.report.entity_id,0);
    const get = tasks.getTaskById.bind(tasks);
    setCurrentUser(null);
    await assert.rejects(save(),/未认证/);
    setCurrentUser(other);
    assert.throws(list,denied);
    await assert.rejects(save(),denied);
    setCurrentUser(owner);
    tasks.getTaskById = id => { const t = get(id); setCurrentUser(other); return t; };
    await assert.rejects(save(),denied);
    tasks.getTaskById = get;
    assert.equal(dialogs,0);
    setCurrentUser(owner);
    beforeSave = () => setCurrentUser(other);
    await assert.rejects(save(),denied);
    assert.equal(dialogs,1);
    setCurrentUser(owner);
    beforeSave = () => ({canceled:true});
    assert.equal((await save()).canceled,true);
    assert.equal(fs.existsSync(output),false);
    setCurrentUser(admin);
    const allowed = ['Later','Moving','Legacy'];
    assert.deepEqual(list(),allowed);
    const hidden = call('listAuditLogs',{}).logs.filter(r=>r.action_target_type==='task'&&r.action_target_id===777);
    for (const code of ['entity_access_refused','entity_access_admin_bypass','LAB_REPORT_WRITE_TASK']) {
      assert(hidden.some(r=>r.action_code===code),code);
    }
    setCurrentUser(owner);
    assert.deepEqual(list(),allowed);
    assert.equal(call('listAuditLogs',{}).errorCode,'UNAUTHORIZED');
    console.log('PASS real ACL: owner, admin, stranger, logout, pre-dialog switch, in-dialog switch, cancel');

    // Change every later section atomically, after the authorized cover was read.
    database.getDatabase = () => reader;
    let changed = false;
    beforeSave = () => {
      tasks.getTaskById = id => {
        const t = get(id);
        tasks.getTaskById = get;
        writer.transaction(()=>{
          writer.exec(`UPDATE analysis_tasks SET task_name='TitleB' WHERE id=777;
            UPDATE external_call_audits SET request_id='CallB' WHERE task_id=777;
            UPDATE recommendations SET recommendation_code='RecB' WHERE task_id=777;
            UPDATE rule_check_logs SET summary='RuleB' WHERE task_id=777;`);
          audit('EventB'); audit('execution_feedback_submitted','task');
        })();
        changed = true;
        return t;
      };
    };
    PDFDocument.prototype.text = function(value,...rest) {
      assert.equal(reader.inTransaction,false,'do not hold a read transaction across PDF rendering');
      lines.push(String(value));
      return text.call(this,value,...rest);
    };
    const render = async () => {
      lines = [];
      const result = await save();
      assert.equal(result.success,true,result.error);
      assert.equal(fs.readFileSync(output).subarray(0,5).toString(),'%PDF-');
      const body = lines.join('\n');
      assert.match(body,/Generated by: User5/);
      assert.match(body,/Legacy/);
      assert.doesNotMatch(body,/FORGED|Hidden|entity_access_|LAB_REPORT_WRITE_TASK|execution_feedback_submitted/);
      return body;
    };
    const before = await render();
    assert(changed);
    beforeSave = undefined;
    const after = await render();
    const markers = body => body.match(/(?:Title|Call|Rec|Rule|Event)[AB]\b/g);
    console.log('PDF before / after:',markers(before),markers(after));
    assert.deepEqual(markers(after),['TitleB','EventB','CallB','RecB','RuleB']);
    assert.deepEqual(registry.verifyArtifact(bytes),previous);
    assert.equal(registry.list().length,1);
    assert.equal(repo.getArchiveVerificationReport().status,'legacy_unverifiable');
    checkLegacy();
    assert.deepEqual(reader.transaction(list)(),['EventB',...allowed]);
    assert.equal(reader.inTransaction,false);
    console.log('PASS registry defaults/bytes unchanged, no implicit registrations, nested read, no transaction during PDFKit');
    assert.deepEqual({first,second,markers:markers(before)},{
      first:['Moving','Legacy'],second:['Moving','Legacy'],markers:['TitleA','CallA','RecA','RuleA']
    });
    console.log('PASS both WAL race boundaries and single-snapshot task/operations/calls/recommendations/rules');
    // A late read failure must not truncate an already selected PDF.
    const saved = fs.readFileSync(output);
    writer.exec('ALTER TABLE rule_check_logs RENAME TO fixture_unavailable_rules');
    assert.equal((await save()).success,false);
    assert.equal(reader.inTransaction,false);
    assert.deepEqual(fs.readFileSync(output),saved);
    console.log('PASS missing final section: snapshot released, prior output preserved');
  } finally {
    PDFDocument.prototype.text = text;
    if (writerHandle) database.getDatabase = writerHandle;
    if (reader?.open) reader.close();
    database?.closeDatabase();
    await require('../dist/main/logger').closeLogStream();
    Module._load = load;
    fs.rmSync(dir,{force:true,recursive:true});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
