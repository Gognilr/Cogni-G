'use strict';
// Q225：W4-4 接口核对只进入真实认证闸、异步注册函数和版本桥，不启侧车、模型或真实任务。
const test = require('node:test');
const assert = require('node:assert/strict');

test('异步反推提交、轮询、取消均须先明确工艺', async t => {
  const registered = new Map(), requests = [], audited = [];
  let signedIn = true, limited = false, qualified = true, checks = 0, served = 'r1';
  const stub = (name, exports) => {
    const id = require.resolve(name === 'electron' ? name : '../dist/' + name);
    const previous = require.cache[id];
    require.cache[id] = {id,filename:id,loaded:true,exports};
    t.after(() => { if (previous) require.cache[id] = previous; else delete require.cache[id]; });
  };
  // sandbox-mode captures app.getPath('userData') at import time. Supply an
  // isolated, uncreated path only; leave the sandbox and production guards real.
  const userData = require('node:path').join(require('node:os').tmpdir(), 'w44-' + require('node:crypto').randomUUID());
  const app = {getPath:key => { assert.equal(key,'userData'); return userData; }};
  stub('electron', {app,ipcMain:{handle:(key,fn) => registered.set(key,fn)}});
  stub('main/ipc-context', {getIsAuthenticated:() => signedIn});
  stub('main/database', {});
  stub('main/logger', {makeLogger:() => ({})});
  stub('main/activity-monitor', {markActivity() {}});
  stub('main/bootstrap', {});
  stub('main/ipc-capabilities', {});
  stub('main/ipc/ml-training', {registerMlTrainingHandlers() {}});
  stub('repositories/audit-repository', {auditRepository:{writeAuditLog:e => audited.push(e.action_code)}});
  stub('services/governance-service', {HIGH_RISK_DIRECT_MUTATION_CHANNELS:new Set()});
  stub('services/referential-integrity-service', {referentialIntegrityService:{getRepairModeStatus:() => ({active:false})}});
  stub('services/license-service', {});
  stub('services/archive-training-service', {});
  stub('services/runtime-mode-service', {isProductionMode:() => true});
  stub('services/ml-model-eligibility', {resolveActiveQualifiedModel:pc => {
    checks++;
    assert.equal(pc,'proc_a');
    return qualified ? {eligible:true,model:{training_run_id:'r1'}} : {eligible:false,reasonCode:'NONE'};
  }});
  const { withAuthGate } = require('../dist/main/ipc-auth-gate');
  const { registerMlHandlers } = require('../dist/main/ipc/ml');
  const { mlBridgeService } = require('../dist/services/ml-bridge-service');
  withAuthGate(() => registerMlHandlers({
    sensitiveIpcLimiter:{tryRemoveTokens:n => { assert.equal(n,1); return !limited; }},
  }));
  t.mock.method(mlBridgeService,'callMLService',async (url,body) => {
    requests.push({url,body});
    return url === '/model_version_status' ? {loadable:true,training_run_id:'r1'}
      : {ok:true,served_training_run_id:served};
  });
  for (const action of ['Submit','Status','Cancel']) {
    const invoke = argument => {
      requests.length = 0;
      checks = 0;
      return registered.get('ml:reverseInfer' + action)({},argument);
    };
    const arg = pc => action === 'Submit' ? {process_code:pc} : pc;
    await t.test(action + ' 无工艺不请求任何模型版本或任务', async () => {
      const cases = [undefined,null,'',' \t ',0,{},[]].map(arg);
      if (action === 'Submit') cases.push(undefined,null,{training_run_id:'r1'});
      for (const missing of cases) {
        const r = await invoke(missing);
        assert.equal(requests.length,0);
        assert.equal(checks,0);
        assert.equal(r.ok,false);
        assert.equal(r.errorCode,'PROCESS_CODE_REQUIRED');
      }
    });
    await t.test(action + ' 全局登录、提交限流、无资格和回执版本不符仍拒绝', async () => {
      signedIn = false;
      try {
        assert.equal((await invoke(undefined)).errorCode,'UNAUTHORIZED');
        assert.equal(requests.length,0);
      } finally { signedIn = true; }
      if (action === 'Submit') {
        limited = true;
        try {
          assert.equal((await invoke(arg('proc_a'))).errorCode,'IPC_RATE_LIMIT_EXCEEDED');
          assert.deepEqual(audited,['IPC_RATE_LIMIT_HIT']);
          assert.equal(requests.length,0);
        } finally { limited = false; }
      }
      qualified = false;
      try {
        await assert.rejects(invoke(arg('proc_a')), /没有可用于生产的已上岗模型/);
        assert.equal(requests.length,0);
      } finally { qualified = true; }
      served = 'wrong-run';
      try { await assert.rejects(invoke(arg('proc_a')), /不是请求的模型版本/); }
      finally { served = 'r1'; }
    });
    await t.test(action + ' 资格查询和传输使用相同的工艺标识', async () => {
      assert.equal((await invoke(arg(' proc_a '))).ok,true);
      assert.equal(checks,1);
      assert.equal(requests.at(-1).url,'/reverse_infer_' + action.toLowerCase());
      for (const {body} of requests) {
        assert.equal(body.process_code,'proc_a');
        assert.equal(body.training_run_id,'r1');
      }
    });
  }
});
