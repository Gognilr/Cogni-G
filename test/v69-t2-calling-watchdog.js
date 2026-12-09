'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');
const { app } = require('electron');
const Database = require('better-sqlite3');
const sourcePath = path.resolve(__dirname, '../src/services/calling-model-watchdog.ts');
const variant = process.argv.find(arg => arg.startsWith('--variant='))?.split('=')[1] || 'green';
let source = fs.readFileSync(sourcePath, 'utf8');
if (variant === 'startup') source = source.replace('options.startup ? options.startedAt :', 'false ? options.startedAt :');
if (variant === 'periodic') source = source.replace('schedule(check, 60_000)', 'schedule(() => {}, 60_000)');
if (variant === 'queue') source = source.replace('options.activeTaskIds ?? []', '[]');
const moduleExports = {};
class TestDate extends Date { static now() { return now; } }
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
  { exports: moduleExports, require, setInterval, Date: TestDate, Number, JSON, AbortController });
const { resetInterruptedCalls, scheduleCallingWatchdog, callingInterruptionReason, runWatchedModelCall, trackModelHttpAttempt } = moduleExports;
const db = new Database(':memory:');
db.exec(`CREATE TABLE analysis_tasks(id INTEGER PRIMARY KEY, task_code TEXT, task_status TEXT, updated_at TEXT);
  CREATE TABLE external_call_audits(id INTEGER PRIMARY KEY, task_id INTEGER, call_status TEXT, error_message TEXT);
  CREATE TABLE audit_logs(id INTEGER PRIMARY KEY, action_code TEXT, action_target_type TEXT, action_target_id INTEGER, detail_json TEXT, created_at TEXT);`);
let failed = 0;
function check(name, fn) { try { fn(); console.log('PASS ' + name); } catch (e) { failed++; console.error('FAIL ' + name + ': ' + e.message); } }
const startedAt = Date.parse('2026-10-22T08:00:00Z');
let now = startedAt;
const add = (id, offset) => { db.prepare('INSERT INTO analysis_tasks VALUES(?,?,?,?)').run(id, 'T'+id, 'calling_model', new Date(startedAt+offset).toISOString()); db.prepare('INSERT INTO external_call_audits VALUES(?,?,?,NULL)').run(id,id,'sending'); };
const audit = (id, task, reason, threshold) => db.prepare(`INSERT INTO audit_logs(action_code,action_target_type,action_target_id,detail_json,created_at)
 VALUES('WATCHDOG_RESET','analysis_task',?,?,datetime('now'))`).run(id, JSON.stringify({reason_code:reason,task_code:task,threshold_iso:threshold}));
let activeTaskIds = [];
const run = startup => resetInterruptedCalls(db, { startedAt, now, startup, timeoutMs: 60_000, activeTaskIds }, audit);
const status = id => db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(id).task_status;
check('T2_STARTUP_ONE_MINUTE_ORPHAN_RESET', () => { add(1,-60_000); add(2,1_000); run(true); assert.equal(status(1),'analysis_failed'); assert.equal(status(2),'calling_model'); assert.equal(callingInterruptionReason(db,1),'PREVIOUS_RUN_INTERRUPTED'); assert.match(db.prepare('SELECT error_message FROM external_call_audits WHERE id=1').get().error_message,/上次运行中断/); });
check('T2_PERIODIC_FAKE_CLOCK_RESET', () => { let tick; const timer=scheduleCallingWatchdog(()=>run(false),(fn,interval)=>{ assert.equal(interval,60_000); tick=fn; return {unref(){}}; }); assert.ok(timer); now=startedAt+60_000; tick(); assert.equal(status(2),'calling_model'); now=startedAt+601_001; tick(); assert.equal(status(2),'analysis_failed'); });
check('T2_ACTIVE_PROCESSING_AND_WAITING_NOT_RESET', () => {
  add(4,1_000); add(5,1_000); add(6,1_000); activeTaskIds=[4,5];
  let tick; scheduleCallingWatchdog(()=>run(false),fn=>{tick=fn;return {unref(){}};});
  now=startedAt+3_601_001; tick();
  assert.equal(status(4),'calling_model','processing task must remain live');
  assert.equal(status(5),'calling_model','waiting task must remain live');
  assert.equal(status(6),'analysis_failed','orphan outside queue must reset');
  assert.equal(db.prepare('SELECT count(*) n FROM audit_logs WHERE action_target_id IN (4,5)').get().n,0);
  assert.equal(db.prepare("SELECT count(*) n FROM external_call_audits WHERE task_id IN (4,5) AND call_status='sending'").get().n,2);
  activeTaskIds=[]; run(false); assert.equal(status(4),'analysis_failed'); assert.equal(status(5),'analysis_failed');
});
check('T2_BOOTSTRAP_QUEUE_STATUS_WIRED', () => {
  const bootstrap=fs.readFileSync(path.resolve(__dirname,'../src/main/bootstrap.ts'),'utf8');
  const begin=bootstrap.indexOf('export function runCallingModelWatchdog('),end=bootstrap.indexOf('/** R61',begin);
  assert.ok(begin>=0 && end>begin);
  const seen=[];let queueReads=0;
  const code=ts.transpileModule(bootstrap.slice(begin,end),{compilerOptions:{module:1,target:9}}).outputText;
  const env={exports:{},Date,parseInt,callingProcessStartedAt:startedAt,getDatabase:()=>db,
    settingsRepository:{get:()=> '60000'},mqGetStatus:()=>{queueReads++;return {processing:{taskId:41},waiting:[{taskId:42}]};},
    resetInterruptedCalls:(_db,options)=>{seen.push(options);return 0;},auditRepository:{writeAuditLog(){}},watchdogLog:{warn(){}}};
  vm.runInNewContext(code,env);env.exports.runCallingModelWatchdog(false);
  assert.deepEqual(Array.from(seen[0].activeTaskIds),[42]);assert.equal(queueReads,1);
  env.exports.runCallingModelWatchdog(true);assert.equal(queueReads,1,'startup must not read runtime queue');
  assert.equal(seen[1].activeTaskIds.length,0);
});
check('T2_AUDIT_FAILURE_ATOMIC_ROLLBACK', () => { add(3,-60_000); assert.throws(()=>resetInterruptedCalls(db,{startedAt,now,startup:true,timeoutMs:60_000},()=>{throw new Error('synthetic audit failure');})); assert.equal(status(3),'calling_model'); assert.equal(db.prepare('SELECT call_status FROM external_call_audits WHERE id=3').get().call_status,'sending'); });

async function testWatchedCall() {
  now = startedAt + 2_000;
  activeTaskIds = [12];
  add(11, 0); add(12, 0);
  let attempt;
  const running = runWatchedModelCall(11, async () => {
    attempt = trackModelHttpAttempt(11, { firstByteMs: 100_000, chunkGapMs: 100_000, overallMs: 1_800_000 });
    return new Promise(() => {});
  });
  const rejected = assert.rejects(running, /MODEL_CALL_STALLED/);
  for (let elapsed = 90_000; elapsed <= 810_000; elapsed += 90_000) {
    now = startedAt + elapsed;
    attempt.heartbeat();
    run(false);
    assert.equal(status(11), 'calling_model');
  }
  now += 160_001;
  run(false);
  await rejected;
  assert.equal(status(11), 'analysis_failed');
  assert.equal(status(12), 'calling_model');
  assert.equal(attempt.signal.aborted, true);
  assert.equal(callingInterruptionReason(db, 11), 'MODEL_CALL_STALLED');
  assert.equal(await runWatchedModelCall(11, async () => 42), 42, '恢复后应释放活动槽');
  console.log('PASS Q215_HEARTBEAT_AND_STALLED_CALL_ABORT');
}
testWatchedCall().catch(error => { failed++; console.error('FAIL Q215_HEARTBEAT_AND_STALLED_CALL_ABORT', error); }).finally(() => {
  db.close();
  app.exit(failed ? 1 : 0);
});
