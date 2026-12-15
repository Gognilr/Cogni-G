// T09: selected real methods, synthetic in-memory SQLite, a fake IPC registrar; no credentials or external services.
'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const ts = require('typescript');
const db = require('better-sqlite3')(':memory:');
function section(file, start, end) {
  const src = fs.readFileSync(file, 'utf8');
  const a = src.indexOf(start), b = src.indexOf(end, a);
  assert.ok(a >= 0 && b > a, file);
  return src.slice(a, b);
}
const service = 'src/services/closed-loop-service.ts';
const code = [
  'class Repo {',
  section('src/repositories/rule-repository.ts','  createCaseReviewFromTask(', '  /** 删除案例复盘'),
  '} const ruleRepository = new Repo();',
  section(service, 'export class ClosedLoopService', '  /**').replace('export ', ''),
  'generateExperienceDrafts() { return []; }',
  section(service, '  createCaseReviewFromTask(', 'export const closedLoopService'),
  'const closedLoopService = new ClosedLoopService();',
  section('src/main/ipc/rule.ts', "  ipcMain.handle('rule:createCaseReviewFromTask'", "  ipcMain.handle('rule:updateCaseReview'"),
  'return { ruleRepository, closedLoopService };'
].join('\n');

db.exec(`
  CREATE TABLE users(id INTEGER PRIMARY KEY, username, role, account_kind, is_active);
  INSERT INTO users VALUES(1, 'operator', 'member', 'human', 1);
  CREATE TABLE analysis_tasks(id INTEGER PRIMARY KEY, task_status, task_code, task_type, task_name, target_summary, is_archived, review_status);
  CREATE TABLE recommendations(id INTEGER PRIMARY KEY, task_id, expert_decision_status, recommendation_code, goal_text);
  CREATE TABLE case_reviews(id INTEGER PRIMARY KEY, linked_task_id, case_code, case_name, case_type, golden_flag, result_summary, review_summary, deviation_summary);
`);
const accepted='accepted', rejected='rejected', partial='partially_accepted';
const feedback = 'feedback_completed', reviewing = 'reviewing', done = 'review_completed';
const first = (sql,...args) => db.prepare(sql).get(...args);
const list = id => db.prepare('SELECT * FROM case_reviews WHERE linked_task_id=? ORDER BY id').all(id);
const actor = { id: 1, username: 'operator', role: 'member' };
const sediments = [];
let allowed = true, handler;
const env = {
  getDatabase:()=>db,
  TaskStatus:{ REVIEWING:reviewing, REVIEW_COMPLETED:done },
  AuditActionCode:{ REVIEW_COMPLETED:done },
  CaseType:{ SUCCESS:'success', FAILURE:'failure', DEVIATION:'deviation' },
  ConclusionFlag:{ PASS:1, FAIL:2, RISK:3 },
  ipcMain:{ handle:(_name, fn)=>{handler=fn;} },
  ctx:{
    assertPositiveInt:n=>assert.ok(Number(n)>0), currentUser:()=>actor,
    assertEntityAccess:(kind,id,right)=>{assert.equal(kind,'task');assert.equal(right,'write');if(!allowed)throw Error('access');}
  },
  taskRepository:{
    getTaskById:id=>first('SELECT * FROM analysis_tasks WHERE id=?',id),
    updateTask:(id,info)=>{ db.prepare('UPDATE analysis_tasks SET review_status=? WHERE id=?').run(info.review_status,id);return first('SELECT * FROM analysis_tasks WHERE id=?',id); }
  },
  recommendationRepository:{
    listRecommendationsByTask:id=>db.prepare('SELECT * FROM recommendations WHERE task_id=? ORDER BY id').all(id),
    updateTaskFeedbackSampleClass:()=>{}
  },
  taskStateMachine:{transition:(id,to)=>db.prepare('UPDATE analysis_tasks SET task_status=? WHERE id=?').run(to,id).changes===1},
  auditRepository:{writeAuditLog:()=>{}},
  caseAutoSedimentationService:{sediment:(id,caseId)=>sediments.push([id,caseId])},
  isScaleupDeductionTaskType:t=>t==='scale_up_deduction'
};
const {ruleRepository,closedLoopService} = new Function(...Object.keys(env),ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText)(...Object.values(env));
const create=id=>handler(null,id);
let seq=0;
function task(statuses, status=feedback, type='current_optimization') {
  const id = ++seq;
  db.prepare('INSERT INTO analysis_tasks VALUES(?,?,?,?,?,?,?,NULL)').run(id,status,'AT-'+id,type,'test','TARGET_ONLY',status==='archived'?1:0);
  statuses.forEach((s,i)=>db.prepare('INSERT INTO recommendations(task_id,expert_decision_status,recommendation_code,goal_text) VALUES(?,?,?,?)').run(id,s,'R'+i,'GOAL_ONLY'));
  return id;
}
for (const statuses of [[],[accepted],[rejected],[accepted,accepted],[rejected,rejected]]) {
  const id=task(statuses);
  assert.equal(create(id),null);
  assert.equal(ruleRepository.createCaseReviewFromTask(id),null);
  assert.deepEqual(list(id),[]);
}
for(const status of [null,'pending','unknown']) {
  const id=task([partial,status]);
  assert.throws(()=>create(id));
  assert.equal(ruleRepository.createCaseReviewFromTask(id),null);
  assert.deepEqual(list(id),[]);
}
for(const id of [task([partial],'draft'),task([partial],feedback,'scale_up_deduction'),9999])
  assert.equal(create(id),null);
const guarded=task([partial]);
for(const bad of [String(guarded),0,-1,0.5,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>create(bad));
allowed=false;assert.throws(()=>create(guarded));allowed=true;
for(const changed of ['is_active=0',"role='other'","account_kind='system'","username='other'"]) {
  db.exec('UPDATE users SET '+changed);
  assert.throws(()=>create(guarded)); assert.equal(list(guarded).length,0);
  db.exec("UPDATE users SET is_active=1, role='member', account_kind='human', username='operator'");
}
for (const status of [feedback,reviewing,done,'archived']) {
  const id=task(status===feedback?[partial]:[accepted,rejected], status);
  const row=create(id);
  assert.equal(row.linked_task_id,id);assert.equal(row.case_type,'deviation');assert.equal(row.golden_flag,0);
  assert.ok(row.result_summary.includes('不代表实际执行或效果'));assert.doesNotMatch(row.result_summary,/TARGET_ONLY|GOAL_ONLY/);
  assert.equal(create(id),null);assert.deepEqual(list(id),[row]);
  if(status===reviewing) {
    assert.equal(closedLoopService.completeReview(id,'operator').case_review_id,null);
    assert.deepEqual(list(id),[row]);assert.deepEqual(sediments,[]);
    assert.equal(env.taskRepository.getTaskById(id).task_status,done);
  }
}
for(const different of [false,true]) {
  const id=task([partial],reviewing);
  if(different) {
    create(id);db.prepare("UPDATE recommendations SET goal_text='CHANGED' WHERE task_id=?").run(id);
  }
  const prior=list(id);
  const saved=closedLoopService.completeReview(id,'operator').case_review_id;
  assert.ok(saved>0);assert.deepEqual(list(id).slice(0,-1),prior);assert.equal(list(id).at(-1).id,saved);
  assert.deepEqual(sediments.at(-1),[id,saved]);
}
const broken=task([partial],reviewing);
db.exec('CREATE TRIGGER drop_receipt BEFORE UPDATE OF review_summary ON case_reviews BEGIN SELECT RAISE(IGNORE); END;');
assert.throws(()=>create(broken));assert.deepEqual(list(broken),[]);
assert.throws(()=>closedLoopService.completeReview(broken,'operator'));assert.deepEqual(list(broken),[]);
assert.equal(env.taskRepository.getTaskById(broken).task_status,reviewing);
assert.equal(sediments.length,2);
db.close();
console.log('PASS T09 manual & automatic decision differences, scope, duplicates, rollback');
