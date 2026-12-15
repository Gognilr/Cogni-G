'use strict';
// 合成记录：复用 S5 真实登记入口，仅建候选；不审批、不上岗、不造资格结论。
const assert = require('node:assert/strict');
const { app, ipcMain } = require('electron');
const crypto = require('crypto'), os = require('os'), fs = require('fs'), path = require('path');
const dist = (...parts) => path.join(__dirname, '..', 'dist', ...parts);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-review-'));
app.setPath('userData', dir);

async function main() {
  let database;
  try {
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 's5.db'));
    // V6.8 单机单人：本测试守受控档（controlled）的逐项业务职责授权；单机档管理员隐式职责由 v68-single-user-duty 守。
    database.getDatabase().prepare("INSERT OR REPLACE INTO app_settings (setting_key, setting_value) VALUES ('security_profile','controlled')").run();
    require(dist('main','ipc-capabilities')).bindSecurityProfileResolver(() => 'controlled');
    const db = database.getDatabase();

    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='model_validation_runs'").get(), 'model_validation_runs table missing');

    const registry = require(dist('services', 'model-registry-service')).modelRegistryService;
    const governance = require(dist('services', 'governance-service')).governanceService;
    const auditRepoModule = require(dist('repositories', 'audit-repository'));
    const audit = auditRepoModule.auditRepository;

    const mkUser = (name) => Number(db.prepare(
      "INSERT INTO users (username,display_name,password_hash,role) VALUES (?,?,?,'admin')",
    ).run(`s5-${name}-${Math.random().toString(36).slice(2, 8)}`, `S5 ${name}`, 'x').lastInsertRowid);
    const trainerId = mkUser('trainer');
    const validatorId = mkUser('validator');
    const trainer = { userId: trainerId, name: 'S5 Trainer', role: 'admin' };

    const PROCESS = 's5_pc';
    governance.grantAccess(trainer, trainerId, 'MODEL_TRAINER', { action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: PROCESS } });

    const addReceiptRun = (suffix, versionId, processCode) => {
      const snapshot = JSON.stringify({ schema_version: 1, suffix, measurements: [{ sample_id: 1, field_code: 'feed_density', value_number: 1.1 }, { sample_id: 1, field_code: 'quality', value_number: 98.1 }, { sample_id: 1, field_code: 'quality_b', value_number: 12.2 }] });
      const dsha = crypto.createHash('sha256').update(snapshot).digest('hex');
      const candidateId = Number(db.prepare(
        "INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES (?,'FEEDBACK',?,?,?,'consumed','S5 Trainer')",
      ).run(processCode, `feedback:${suffix}`, snapshot, dsha).lastInsertRowid);
      const runId = `s5-run-${suffix}`;
      const paths = { snapshot_path: `/real/s5/${versionId}.json`, artifact_paths: { model_meta: '/real/s5/meta.json', scaler: '/real/s5/scaler.pkl', models: [`/real/s5/model-${versionId}.pkl`, `/real/s5/model-b-${versionId}.pkl`] } };
      const metrics = { status: { quality: { r2: 0.94, validation_available: true, validation_mode: 'kfold_random', skill_score: 0.9 }, quality_b: { r2: 0.81, validation_available: true, validation_mode: 'kfold_random', skill_score: 0.72 } }, version: { version_id: versionId, training_run_id: runId, sample_count: 100, target_count: 2, snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths } };
      const validation = { passed: true, dataset_sha256: dsha };
      return Number(db.prepare(`INSERT INTO model_training_runs
        (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)
        VALUES (?,?,'LOCAL_TRAINING',?,?,?,?,?,?,?,'validated',?,'S5 Trainer')`).run(
        candidateId, processCode, runId, JSON.stringify({ feature_field_codes: ['feed_density'], target_field_codes: ['quality','quality_b'], model_type: 'xgboost' }), snapshot, dsha, JSON.stringify(metrics), JSON.stringify(validation), JSON.stringify(paths), trainerId,
      ).lastInsertRowid);
    };

    const run = addReceiptRun('review', 301, PROCESS);
    const model = registry.registerCandidate(run, trainer);
    const snapshot = db.prepare('SELECT dataset_sha256 FROM model_training_runs WHERE id=?').get(run).dataset_sha256;
    const { createIpcContext, setCurrentUser } = require(dist('main','ipc-context'));
    const { capabilityManager } = require(dist('main','ipc-capabilities'));
    const { registerModelValidationHandlers } = require(dist('main','ipc','model-validation'));
    const account = db.prepare('SELECT id, username, display_name, role FROM users WHERE id=?').get(validatorId);
    const handlers = new Map(), register = ipcMain.handle;
    try {
      ipcMain.handle = (name, handler) => handlers.set(name,handler);
      registerModelValidationHandlers(createIpcContext());
    } finally { ipcMain.handle = register; }
    const base = { model_registry_id:model.id, process_code:PROCESS, validation_type:'BATCH_HOLDOUT',
      dataset_snapshot_id:snapshot, metrics:{mae_by_target:{quality:0, quality_b:0.03}}, pass:true };
    const list = () => handlers.get('modelValidation:list')({}, {model_registry_id:model.id});
    const write = args => handlers.get('modelValidation:record')({}, { ...base, ...args,
      capabilityToken: capabilityManager.issue('model.validation.record',validatorId) });
    setCurrentUser(account);
    assert.equal(write({}).ok,false,'受控管理员不得绕过职责');
    governance.grantAccess(trainer,validatorId,'MODEL_VALIDATOR',{action:'VALIDATE',resource_type:'MODEL_VALIDATION',resource_id:String(model.id),scope:{}});
    db.prepare('UPDATE users SET is_active=0 WHERE id=?').run(validatorId);
    assert.equal(list().errorCode, 'UNAUTHORIZED');
    assert.equal(write({}).errorCode,'UNAUTHORIZED');
    db.prepare('UPDATE users SET is_active=1 WHERE id=?').run(validatorId);
    assert.equal(write({metrics:{mae_by_target:{quality:0,other:0.1}}}).errorCode,'VALIDATION_TARGET_OUT_OF_SCOPE');
    assert.equal(write({metrics:{mae_by_target:{quality:0}}}).errorCode,'VALIDATION_METRICS_INVALID');
    assert.equal(write({metrics:{mae_by_target:{quality:0,quality_b:-1}}}).errorCode,'VALIDATION_METRICS_INVALID');
    assert.equal(write({metrics:{...base.metrics,engine_run_id:'not-engine'}}).errorCode,'VALIDATION_METRICS_INVALID');
    assert.equal(write({pass:undefined}).ok,false);
    for (const n of [0,1.5]) {
      assert.equal(write({validation_type:'SHADOW',metrics:{sample_count:n,failure_rate:0,constraint_violation_rate:0,
        same_snapshot:true,recommendations_written:0}}).errorCode,'VALIDATION_METRICS_INVALID');
    }
    const original = audit.writeAuditLog;
    try {
      audit.writeAuditLog = () => { throw new Error('injected audit failure'); };
      const rejected = write({});
      assert.equal(rejected.ok,false);
      assert.match(rejected.errorMsg,/injected audit/);
    } finally { audit.writeAuditLog = original; }
    assert.equal(list().data.length,0);
    const saved = write({});
    assert.equal(saved.ok,true,JSON.stringify(saved));
    assert.equal(write({}).errorCode,'VALIDATION_RUN_DUPLICATE');
    const history = list().data;
    assert.equal(history.length,1);
    assert.equal(history[0].id,saved.data.id);
    assert.deepEqual(JSON.parse(history[0].metrics_json),base.metrics);

    // 无资格、无审批的人工作业候选；更正只追加，不代替模型资格。
    assert.equal(history[0].can_correct,true);
    const parent = saved.data.id;
    const change = { supersedes_validation_id:parent, correction_reason:'核对后改判', pass:false };
    await new Promise(resolve=>setTimeout(resolve,12));
    assert.equal(write({...change,correction_reason:' '}).ok,false);
    assert.equal(write({...change,supersedes_validation_id:'another-record'}).errorCode,'VALIDATION_CORRECTION_STALE');
    assert.equal(write({...change,validation_type:'TIME_HOLDOUT'}).errorCode,'VALIDATION_CORRECTION_STALE');
    assert.equal(write({...change,process_code:'another'}).errorCode,'CROSS_PROCESS_REFERENCE');
    assert.equal(write({...change,metrics:{...base.metrics,engine_run_id:'not-engine'}}).errorCode,'VALIDATION_METRICS_INVALID');
    db.prepare('UPDATE users SET is_active=0 WHERE id=?').run(validatorId);
    assert.equal(write(change).errorCode,'UNAUTHORIZED');
    db.prepare('UPDATE users SET is_active=1 WHERE id=?').run(validatorId);
    try {
      audit.writeAuditLog = () => { throw new Error('injected correction audit failure'); };
      const rejected = write(change);
      assert.equal(rejected.ok,false);
      assert.match(rejected.errorMsg,/injected correction audit/);
    } finally { audit.writeAuditLog = original; }
    assert.equal(list().data.length,1);
    const corrected = write(change);
    assert.equal(corrected.ok,true,JSON.stringify(corrected));
    assert.equal(write(change).errorCode,'VALIDATION_CORRECTION_STALE');
    const amended = list().data;
    assert.equal(amended.length,2);
    assert.deepEqual(amended.map(r=>[r.id,r.current_for_snapshot,r.can_correct]),[[corrected.data.id,true,true],[parent,false,false]]);
    assert.equal(amended[1].metrics_json,history[0].metrics_json);
    assert.equal(amended[1].executed_at,history[0].executed_at);
    assert.equal(amended[1].pass,1);
    assert.equal(amended[0].pass,0);
    assert.equal(JSON.parse(amended[0].metrics_json).supersedes_validation_id,parent);
    assert.equal(JSON.parse(amended[0].metrics_json).correction_reason,change.correction_reason);
    // 现有晋级服务按类型取最新；快照读方也必须取同一项，旧的通过记录不可继续充当事实。
    const facts = require(dist('services','champion-challenger-service')).championChallengerService.validationFacts(model);
    assert.equal(facts.BATCH_HOLDOUT.id,corrected.data.id);
    assert.equal(facts.BATCH_HOLDOUT.pass,0);
    const exact = db.prepare("SELECT pass,id FROM model_validation_runs WHERE model_registry_id=? AND validation_type=? AND dataset_snapshot_id=? ORDER BY executed_at DESC,rowid DESC LIMIT 1").get(model.id,base.validation_type,snapshot);
    assert.equal(exact.id,corrected.data.id);
    assert.equal(exact.pass,0);
    console.log('PASS Q142 CURRENT MANUAL APPEND');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM model_qualifications WHERE model_registry_id=?').get(model.id).n,0);
    assert.equal(db.prepare('SELECT status FROM ml_model_registry WHERE id=?').get(model.id).status,'candidate');
    setCurrentUser(null);
    console.log('PASS Q143 IPC REVIEW AND ROLLBACK');

    const { loadRenderer } = require('./helpers/renderer-vm');
    const fields = {mlValSubmit:{},mlValType:{value:'BATCH_HOLDOUT'},mlValMetricsArea:{},
      mlValPreview:{},mlValPass:{value:''},mlValSnapshot:{value:snapshot}};
    let requests = 0, dispatch = 0;
    const inputs = ['quality','quality_b'].map(key => ({ value:'0',getAttribute:()=>key }));
    const vm = loadRenderer(['src/renderer/pages/page-ml-monitor.js'], {
      Boolean,NaN,currentUserInfo:account,document:{ getElementById:id=>fields[id],querySelectorAll:()=>inputs },
      window:{ withCapability: async (_op,_hint,fn) => { dispatch++; return fn('test-only'); }, api:{
        modelQualification:{declaredTargets:async () => ({ ok:true,data:['quality','quality_b'] })},
        modelValidation:{ list:async () => ({ok:true,data:amended}), record:async () => {
          requests++; return {ok:true}; // 非真实回执，不能报成功
        } }
      } }
    });
    vm.context._mlGovernanceRows = [{id:model.id,process_code:PROCESS,dataset_sha256:snapshot}];
    const submit = () => vm.call('mlSubmitValidationRun',model.id,PROCESS);
    await vm.call('mlRecordValidationRun',model.id,PROCESS);
    assert.match(vm.modals[0].body,/id="mlValPass"[^>]*><option value=""/);
    assert.ok(fields.mlValMetricsArea.innerHTML.includes('quality_b'));
    await submit(); assert.equal(fields.mlValPreview.textContent,undefined);
    fields.mlValPass.value='1';
    for (const bad of ['', '2abc', '1e-999', '-1']) {
      inputs[1].value=bad; await submit();
      assert.equal(fields.mlValPreview.textContent,undefined);
    }
    inputs[1].value='0.03'; await submit();
    assert.match(fields.mlValPreview.textContent,/quality_b：0.03/);
    inputs[1].value='0.04'; await submit();
    assert.match(fields.mlValPreview.textContent,/quality_b：0.04/);
    assert.equal(dispatch,0);
    await Promise.all([submit(),submit()]);
    assert.deepEqual([requests,dispatch],[1,1]);
    assert.ok(!vm.toasts.some(t=>t.type==='success'));
    await vm.call('mlListValidationRuns',model.id);
    assert.match(vm.modals.at(-1).body,/quality：0/);
    assert.match(vm.modals.at(-1).body,/quality_b：0.03/);
    assert.match(vm.modals.at(-1).body,/核对后改判/);
    assert.equal(vm.modals.at(-1).body.split('ml.correctValidationRun').length,2);
    await vm.call('mlCorrectValidationRun',model.id,parent);
    assert.equal(vm.modals.length,2);
    fields.mlValReason = {value:''};
    await vm.call('mlCorrectValidationRun',model.id,corrected.data.id);
    assert.match(vm.modals.at(-1).body,/id="mlValReason"/);
    await submit();
    assert.equal(requests,1);
    fields.mlValReason.value='更新原指标';
    await submit();
    assert.match(fields.mlValPreview.textContent,/更新原指标/);
    assert.ok(fields.mlValPreview.textContent.includes(corrected.data.id));
    assert.equal(requests,1);
    vm.context.currentUserInfo = {role:'operator'};
    await vm.call('mlRecordValidationRun',model.id,PROCESS);
    assert.equal(vm.modals.length,3);
    console.log('PASS Q142 PREVIEW AND Q143 METRICS');
  } finally { if (database) database.closeDatabase(); }
}
app.whenReady().then(main).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
