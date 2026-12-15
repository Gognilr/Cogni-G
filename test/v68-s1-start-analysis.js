'use strict';

/**
 * V6.8 S1-2 · 「开始分析」统一入口（⚠ 安全：C2 仍是唯一必经的人工确认）。
 *
 * 此前交接结果卡「已关联任务 #N」无出口，草稿行主按钮恒为「录入数据」，一次分析要经过
 * 提交分析 → 衡算确认 → 脱敏策略预览 → 选择模型与方式 → C2 完整外发预览。本门在 vm 沙盘里加载真实的
 * task-readiness.js，对 window.startTaskAnalysis 做行为断言（方案 §4 S1-2 完成门 ①–④ 与反例）：
 *   ① 文件交接任务（单模型、策略全覆盖、该工艺已有确认记录）→ 从结果卡一步到 callModel（C2 由它触发），中间零弹窗；
 *   ② 预览里有未覆盖项 → 仍先弹脱敏策略预览，且不会调用模型（发送本身另有 C3 阻断）；
 *   ③ 该工艺从未有过人工确认的出境 → 仍弹脱敏策略预览；
 *   ④ 未就绪 → 进编辑器并列出缺项，不流转状态、不调用模型；
 *   其余「该挡的仍挡」：
 *   ⑤ 预览/历史查询失败 → 按「需要预览」处理（宁可多弹）；
 *   ⑥ 启用多个模型 / 混合路由 / 沙箱 → 仍弹选择框，不自动调用；
 *   ⑦ 物料衡算有不平衡 → 仍确认一次，确认前不流转、不调用；
 *   ⑧ 使用者主动「调整脱敏策略」→ 无条件先弹预览；
 *   ⑨ 状态机拒绝流转 → 不调用模型；
 *   ⑩ 本地路由 → 走本地分析确认，不外发、不弹脱敏预览；
 *   ⑪ 接线：交接结果卡有「开始分析 / 先看看数据」，草稿行主按钮是「开始分析」，编辑器提交也走同一入口，
 *      编辑器里不再保留第二份就绪判定。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

const READY_DETAIL = (status) => ({
  task: { id: 5, task_type: 'current_optimization', task_status: status || 'draft' },
  raw_materials: [], device_areas: [{}],
  process_metric_values: [{ actual_value: 501.2, is_external_send: 1 }],
  stage_result_values: [], product_result_values: [], raw_material_metrics: [],
});

/** 组装一次「开始分析」环境：所有页面级依赖都是可观测的桩。 */
function boot(over) {
  over = over || {};
  const log = { transitions: [], calls: [], popups: [], editors: [], preview: 0, choose: 0, local: 0, updates: [], confirms: [] };
  const env = loadRenderer(['src/renderer/pages/task-readiness.js'], {
    currentOperatorName: '测试员',
    currentUserInfo: { id: 8, role: 'operator' },
    currentPage: 'page-task-center',
    currentRoutingPolicy: over.policy || 'cloud_only',
    callModel: async (...a) => { log.calls.push(a); },
    openDesensPreview: () => { log.preview++; },
    chooseOutboundMethod: () => { log.choose++; },
    startLocalAnalysis: (id, provider) => { log.local++; log.boundId = provider && provider.id; },
    openTaskDataEditor: (id) => { log.editors.push(id); },
    switchPage: page => { env.context.currentPage = page; },
    showConfirmModal: (message, onConfirm) => { log.confirms.push({ message, onConfirm }); },
    window: {
      featureVisible: key => key==='offline.cdp' && !!over.offline,
      _sandboxActive: !!over.sandbox,
      runTaskBalanceCheck: over.balance,
      api: {
        task: {
          getDetail: async () => (over.detail === undefined ? READY_DETAIL(over.status) : over.detail),
          transition: async (...a) => { log.transitions.push(a); return over.transitionResult === undefined ? true : over.transitionResult; },
          update: async (...a) => { log.updates.push(a); return { ok: true }; },
        },
        desensitization: {
          previewFull: over.previewFull || (async () => ({ fields: [{ field_code: 'x',level:'P1' }], uncovered_count: 0,
            source:'pipeline', prompt_text:'[{"role":"user","content":"synthetic"}]' })),
          outboundHistory: over.history || (async () => ({ ok: true, data: { confirmed_before: true } })),
        },
        model: { listProviders: async () => over.providers || [{ id: 'p1', enabled: true, provider_type: 'cloud', is_default: true, api_key_configured: true }] },
      },
    },
  });
  // 任何 showModal 都算一次弹窗
  const showModal = env.window.showModal;
  env.window.showModal = (...a) => { log.popups.push(a[0]); return showModal(...a); };
  return { env, log };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

(async () => {
  await test('① 单模型、策略全覆盖、该工艺已有确认记录 → 一步到 callModel，中间零弹窗', async () => {
    const { env, log } = boot();
    const r = await env.call('startTaskAnalysis', 5);
    await flush();
    assert.strictEqual(r.step, 'call-model');
    assert.strictEqual(log.transitions.length, 1);
    assert.strictEqual(log.transitions[0][1], 'ready_for_review');
    assert.strictEqual(log.calls.length, 1, '应恰好调用一次 callModel（C2 完整外发预览由它触发）');
    assert.deepStrictEqual([log.preview, log.choose, log.popups.length, log.confirms.length], [0, 0, 0, 0], '中间不得有任何弹窗');
    assert.strictEqual(log.updates.length, 0, '选择模型不是外发批准：必须等待真实请求构建和 C2 人工确认');
  });

  await test('② 预览里有未覆盖项 → 仍先弹脱敏策略预览，不调用模型', async () => {
    const { env, log } = boot({ previewFull: async () => ({ fields: [{ field_code: 'x' }], uncovered_count: 2 }) });
    const r = await env.call('startTaskAnalysis', 5);
    await flush();
    assert.deepStrictEqual([r.step, r.reason], ['policy-preview', 'uncovered']);
    assert.strictEqual(log.preview, 1);
    assert.strictEqual(log.calls.length, 0);
  });

  await test('③ 该工艺从未有过人工确认的出境 → 仍弹脱敏策略预览', async () => {
    const { env, log } = boot({ history: async () => ({ ok: true, data: { confirmed_before: false } }) });
    const r = await env.call('startTaskAnalysis', 5);
    await flush();
    assert.deepStrictEqual([r.step, r.reason], ['policy-preview', 'first_outbound']);
    assert.strictEqual(log.preview, 1);
    assert.strictEqual(log.calls.length, 0);
  });

  await test('④ 未就绪 → 进编辑器并列出缺项，不流转、不调用模型', async () => {
    const detail = READY_DETAIL('draft'); detail.process_metric_values = [];
    const { env, log } = boot({ detail });
    const r = await env.call('startTaskAnalysis', 5);
    assert.strictEqual(r.step, 'readiness');
    assert.ok(r.missing.some((m) => /工艺参数/.test(m)), '缺项应包含工艺参数');
    assert.deepStrictEqual(log.editors, [5]);
    assert.ok(env.toasts.some((t) => /还缺：/.test(t.message) && /工艺参数/.test(t.message)), '应把缺项列给使用者');
    assert.deepStrictEqual([log.transitions.length, log.calls.length], [0, 0]);
  });

  await test('Q037 复盘只认本轮实测，包括有效零值，不以成品目标替代', async () => {
    const make = (product) => {
      const detail = READY_DETAIL('draft');
      detail.task.task_type = 'review_diagnosis';
      detail.stage_result_values = [{ current_value_number: 1 }];
      detail.product_result_values = [product];
      return boot({ detail, policy: 'local_only' });
    };
    for (const product of [{ current_value_number: 0 }, { actual_value_number: 0 }]) {
      const { env, log } = make(product);
      assert.strictEqual((await env.call('startTaskAnalysis', 5)).step, 'local');
      assert.strictEqual(log.transitions.length, 1);
      assert.strictEqual(log.local, 1);
      assert.strictEqual(log.calls.length, 0, '测试只触及本地确认入口桩，不外发或调用真实模型');
    }
    for (const product of [{ target_value_number: 5 }, { target_value_number: 5, current_value_number: Infinity }]) {
      const { env, log } = make(product);
      const response = await env.call('startTaskAnalysis', 5);
      assert.strictEqual(response.step, 'readiness');
      assert.ok(response.missing.some((name) => /成品质量/.test(name)));
      assert.strictEqual(log.transitions.length, 0);
      assert.strictEqual(log.local, 0);
    }
  });

  await test('⑤ 预览 / 历史查询失败 → 按「需要预览」处理（宁可多弹）', async () => {
    const a = boot({ previewFull: async () => { throw new Error('boom'); } });
    assert.strictEqual((await a.env.call('startTaskAnalysis', 5)).reason, 'preview_failed');
    const b = boot({ history: async () => { throw new Error('boom'); } });
    assert.strictEqual((await b.env.call('startTaskAnalysis', 5)).reason, 'history_failed');
    const c = boot({ history: async () => ({ ok: false }) });
    assert.strictEqual((await c.env.call('startTaskAnalysis', 5)).reason, 'first_outbound');
    const d = boot({ previewFull: async () => ({ fields: [], uncovered_count: 0 }) });
    assert.strictEqual((await d.env.call('startTaskAnalysis', 5)).reason, 'no_fields');
    await flush();
    for (const x of [a, b, c, d]) assert.strictEqual(x.log.calls.length, 0, '检查失败时不得调用模型');
  });

  await test('S1-2 规则回退及未核实预览/历史不免策略检查', async () => {
    const full = {source:'pipeline', prompt_text:'[{"role":"user","content":"synthetic"}]',
      fields:[{field_code:'x',level:'AFFINE'}], uncovered_count:0};
    for (const bad of [
      {prompt_text:null,preview_error:'no template'}, {prompt_text:null}, {preview_error:'partial'},
      {source:undefined},{fields:{}},{fields:[null]},{fields:[{field_code:'x',level:'UNCOVERED'}]},
      {fields:[{field_code:'x',level:'unknown'}]},{fields:[{field_code:'',level:'P0'}]},
      {uncovered_count:'0'}, {uncovered_count:undefined}, {uncovered_count:-1}, {ok:false}
    ]) {
      let reads=0;
      const x=boot({previewFull:async()=>({...full,...bad}),history:async()=>{reads++;return{ok:true,data:{confirmed_before:true}};}});
      assert.equal((await x.env.call('startTaskAnalysis',5)).step,'policy-preview');
      await flush();assert.deepStrictEqual([reads,x.log.preview,x.log.calls.length,x.log.choose],[0,1,0,0]);
    }
    for (const reply of [{ok:'false'},{ok:1},{ok:true,errorCode:'FAILED'}]) {
      const x=boot({history:async()=>({...reply,data:{confirmed_before:true}})});
      assert.equal((await x.env.call('startTaskAnalysis',5)).reason,'first_outbound');
      await flush();assert.deepStrictEqual([x.log.preview,x.log.calls.length],[1,0]);
    }
  });

  await test('S1-2 模型捷径仅认明确配置，不能借失效回执跨路由', async () => {
    const one={id:'c',enabled:true,provider_type:'cloud',api_key_configured:true};
    for (const providers of [[null],{ok:false},[{...one,enabled:'false'}],[one,{...one,enabled:false}],
      [{...one,id:' '}],[{...one,provider_type:'unknown'}]]) {
      const x=boot({providers});const result=await x.env.call('startTaskAnalysis',5);
      assert.equal(result.step,'providers-unavailable');assert.deepStrictEqual([x.log.calls.length,x.log.choose],[0,0]);
    }
    for (const key of [false,undefined,'yes']) {
      const x=boot({providers:[{...one,api_key_configured:key}]});
      assert.equal((await x.env.call('startTaskAnalysis',5)).step,'choose-model');
      assert.deepStrictEqual([x.log.calls.length,x.log.choose],[0,1]);
    }
    for(const mode of ['sandbox-unknown','feature-unknown','feature-error']){
      const x=boot({providers:[one]});
      if(mode==='sandbox-unknown')x.env.window._sandboxActive=undefined;
      if(mode==='feature-unknown')x.env.window.featureVisible=()=>undefined;
      if(mode==='feature-error')x.env.window.featureVisible=()=>{throw Error('unknown');};
      assert.equal((await x.env.call('startTaskAnalysis',5)).step,'choose-model');
      assert.deepStrictEqual([x.log.calls.length,x.log.choose],[0,1]);
    }
    const pc={id:'pc',enabled:true,provider_type:'local',local_loopback:true};
    for(const providers of [[pc,{...pc,enabled:false}],[{...pc,enabled:'true'}],[{...pc,id:42}],
        [{...pc,id:' pc'}],[{...pc,is_default:'false'}]]){
      const detail=READY_DETAIL();detail.task.forced_routing_policy='local_only';detail.process_metric_values[0].is_external_send=0;
      const x=boot({providers,detail});
      assert.equal((await x.env.call('startTaskAnalysis',5)).step,'local-provider');
      assert.deepStrictEqual([x.log.transitions.length,x.log.local,x.log.calls.length,x.log.choose],[0,0,0,0]);
    }
  });

  await test('⑥ 多个模型 / 混合路由 / 沙箱 / 唯一模型是本地的 → 仍弹选择框，不自动调用', async () => {
    const two = boot({ providers: [{ id: 'a', enabled: true, provider_type: 'cloud' }, { id: 'b', enabled: true, provider_type: 'cloud' }] });
    assert.strictEqual((await two.env.call('startTaskAnalysis', 5)).step, 'choose-model');
    const hybrid = boot({ policy: 'hybrid' });
    assert.strictEqual((await hybrid.env.call('startTaskAnalysis', 5)).step, 'choose-model');
    const sandbox = boot({ sandbox: true });
    assert.strictEqual((await sandbox.env.call('startTaskAnalysis', 5)).step, 'choose-model');
    const localOnly = boot({ providers: [{ id: 'l', enabled: true, provider_type: 'local' }] });
    assert.strictEqual((await localOnly.env.call('startTaskAnalysis', 5)).step, 'choose-model');
    const none = boot({ providers: [] });
    assert.strictEqual((await none.env.call('startTaskAnalysis', 5)).step, 'choose-model');
    for (const x of [two, hybrid, sandbox, localOnly, none]) { assert.strictEqual(x.log.calls.length, 0); assert.strictEqual(x.log.choose, 1); }
  });

  await test('⑦ 物料衡算有不平衡 → 仍确认一次；确认前不流转、不调用；确认后才继续', async () => {
    const { env, log } = boot({ balance: async () => ({ violations: [{}, {}] }) });
    const r = await env.call('startTaskAnalysis', 5);
    assert.strictEqual(r.step, 'balance-confirm');
    assert.strictEqual(log.confirms.length, 1);
    assert.ok(/2 处不平衡/.test(log.confirms[0].message));
    assert.deepStrictEqual([log.transitions.length, log.calls.length], [0, 0], '确认前不得流转或调用');
    await log.confirms[0].onConfirm();
    await flush();
    assert.deepStrictEqual([log.transitions.length, log.calls.length], [1, 1], '确认后才继续');
  });

  await test('⑧ 使用者主动「调整脱敏策略」→ 无条件先弹预览（即使全覆盖且有确认记录）', async () => {
    const { env, log } = boot();
    const r = await env.call('startTaskAnalysis', 5, { adjustPolicy: true });
    await flush();
    assert.deepStrictEqual([r.step, r.reason], ['policy-preview', 'user_requested']);
    assert.deepStrictEqual([log.preview, log.calls.length], [1, 0]);
  });

  await test('⑨ 状态机拒绝流转 → 不调用模型', async () => {
    const { env, log } = boot({ transitionResult: false });
    const r = await env.call('startTaskAnalysis', 5);
    assert.strictEqual(r.step, 'transition');
    assert.deepStrictEqual([log.calls.length, log.preview, log.choose], [0, 0, 0]);
    assert.ok(env.toasts.some((t) => t.type === 'error'));
  });

  await test('Q086 草稿只认裸 true；错任务、无账号、写回未确定不推进', async () => {
    const noNext = log => assert.deepStrictEqual([log.local, log.calls.length, log.preview, log.choose], [0,0,0,0]);
    for (const receipt of [null, undefined, { ok: false }, { ok: true }, 1, 'true', new Error('test')]) {
      const {env,log} = boot();
      env.window.api.task.transition = async () => { if (receipt instanceof Error) throw receipt; return receipt; };
      assert.strictEqual((await env.call('startTaskAnalysis', 5)).step, 'transition');
      noNext(log);
    }
    for (const setup of [
      x => { x.context.currentUserInfo = null; },
      x => { x.window.api.task.getDetail = async () => ({ ...READY_DETAIL(), task:{...READY_DETAIL().task, id:9} }); },
      x => { x.window.taskEditorAllowsAnalysis = id => id !== 5; },
      x => { x.window.taskEditorAllowsAnalysis = () => ({ok:true}); },
      x => { x.window.taskEditorAllowsAnalysis = () => { throw Error('unknown'); }; }
    ]) {
      const {env,log} = boot(); setup(env);
      assert.strictEqual((await env.call('startTaskAnalysis',5)).ok, false);
      assert.strictEqual(log.transitions.length,0); noNext(log);
    }
  });

  await test('Q086 旧详情、迟到的确认、失效页面与回执不得换人续跑', async () => {
    const swap = env => { env.context.currentUserInfo = { id:8, role:'operator' }; };
    for (const stage of ['detail','transition','preview','history','providers','timer']) {
      const {env,log} = boot();
      const api = env.window.api;
      if (stage === 'detail') api.task.getDetail = async () => { swap(env); return READY_DETAIL(); };
      if (stage === 'transition') api.task.transition = async () => { swap(env); return true; };
      if (stage === 'preview') api.desensitization.previewFull = async () => { swap(env); return {fields:[{}]}; };
      if (stage === 'history') api.desensitization.outboundHistory = async () => { env.context.currentPage = 'page-dashboard'; throw Error(); };
      if (stage === 'providers') api.model.listProviders = async () => { swap(env); return []; };
      await env.call('startTaskAnalysis',5,{adjustPolicy:stage==='timer'});
      if (stage === 'timer') swap(env);
      await flush();
      if (stage === 'detail') assert.strictEqual(log.transitions.length,0);
      assert.deepStrictEqual([log.local,log.calls.length,log.preview,log.choose],[0,0,0,0]);
    }
    for (const stale of ['actor','page','superseded','pending','same']) {
      const {env,log} = boot({balance:async () => ({violations:[{}]})});
      await env.call('startTaskAnalysis',5);
      if (stale === 'actor') swap(env);
      if (stale === 'page') env.context.currentPage = 'page-dashboard';
      if (stale === 'superseded') await env.call('startTaskAnalysis',5);
      if (stale === 'pending') env.window.taskEditorAllowsAnalysis = () => false;
      await log.confirms[0].onConfirm(); await log.confirms[0].onConfirm();
      assert.strictEqual(log.transitions.length,stale==='same'?1:0);
    }
  });

  await test('Q086 编辑器同一任务写回后继续；换任务或根替换终止', async () => {
    for (const mode of ['same','other','replaced']) {
      const {env,log} = boot({policy:'local_only'});
      let root = {};
      Object.assign(env.context,{currentPage:'page-task-data-editor',currentEditTaskId:5,document:{getElementById:()=>root}});
      env.window.taskEditorAllowsAnalysis = id => id===5;
      env.window.api.task.getDetail = async () => {
        if (mode==='other') env.context.currentEditTaskId = 9;
        if (mode==='replaced') root = {};
        return READY_DETAIL();
      };
      await env.call('startTaskAnalysis',5);
      assert.deepStrictEqual([log.transitions.length,log.local],mode==='same'?[1,1]:[0,0]);
    }
  });

  await test('Q086 同一页面与列表共用实际编辑队列，不跨过待回写或复用旧就绪结果',async()=>{
    for(const mode of ['waiting','failed','success','stale','retry']){
      const grid={dataset:{},contains:()=>false}, writes=[];
      let release,reads=0,moved=0,opened=0;
      const env=loadRenderer(['src/renderer/pages/task-readiness.js','src/renderer/pages/page-task-data-editor.js'],{
        currentPage:'page-task-data-editor',currentEditTaskId:5,currentUserInfo:{id:8,role:'operator'},
        currentOperatorName:'test',currentRoutingPolicy:'local_only',
        document:{addEventListener(){},getElementById:id=>id==='editorScrollContainer'?grid:null},
        switchPage:id=>{env.context.currentPage=id;},startLocalAnalysis:()=>{opened++;},
        window:{GwFeatureModules:{taskDataEditorState:{get:()=>null}},api:{
          process:{updateMetricValue:(id,v)=>{writes.push(v.actual_value);return new Promise(done=>{release=done;});}},
          task:{getDetail:async()=>{reads++;return READY_DETAIL();},transition:async()=>{moved++;return true;}},
        }},
      });
      env.context.scheduleStepperRefresh=()=>{};
      env.window.runTaskBalanceCheck=null;
      env.call('_tdeWritesForTask',5);
      const write=env.call('updateMetricNumeric',1,'actual','0');
      if(mode==='stale'||mode==='retry'){
        release(true);await write;
        let detail;
        env.window.api.task.getDetail=async()=>new Promise(done=>{detail=done;});
        const start=env.call('startTaskAnalysis',5);
        const change=env.call('updateMetricNumeric',1,'actual','1');
        release(true);await change;detail(READY_DETAIL());
        assert.equal((await start).ok,false);assert.equal(moved,0);
        if(mode==='retry'){
          env.window.api.task.getDetail=async()=>READY_DETAIL();
          assert.equal((await env.call('submitTaskForReview',5)).ok,true);
        }
      } else {
        env.context.currentPage='page-task-center';
        if(mode!=='waiting'){release(mode==='success');await write;}
        const before=reads;
        const result=await env.call('startTaskAnalysis',5);
        assert.equal(result.ok,mode==='success');
        if(mode!=='success')assert.equal(reads,before,'blocked before reading incomplete inputs');
        if(mode==='waiting'){release(true);await write;}
      }
      const expected=['retry','success'].includes(mode)?1:0;
      assert.deepStrictEqual([moved,opened],[expected,expected],mode);
      assert.equal(writes[0],0);
    }
  });

  // J54 在提交路径里桩掉了进度刷新。这里保留实际队列、刷新、向导、按钮和统一入口。
  function editorProgress() {
    const nodes = {
      editorScrollContainer:{dataset:{},contains:()=>false},
      editorRibbonInline:{querySelector:()=>null}, editorStepperWrap:{querySelector:()=>null}, editorBannerWrap:{},
      editorWizardReadiness:{}, editorWizardSubmit:{disabled:false},
    };
    const calls = [], timers = new Set();
    const env = loadRenderer(['src/renderer/pages/task-readiness.js','src/renderer/pages/page-task-data-editor.js'], {
      currentPage:'page-task-data-editor', currentEditTaskId:5, currentUserInfo:{id:8,role:'operator'},
      currentOperatorName:'test', currentRoutingPolicy:'local_only',
      setTimeout:fn=>{timers.add(fn);return fn;}, clearTimeout:fn=>timers.delete(fn),
      document:{addEventListener(){},getElementById:id=>nodes[id]},
      switchPage:id=>{env.context.currentPage=id;}, startLocalAnalysis:id=>calls.push(['local',id]),
      window:{GwFeatureModules:{taskDataEditorState:{get:()=>null}},api:{
        process:{updateMetricValue:async(id,v)=>{calls.push(['write',v.actual_value]);return true;}},
        task:{getDetail:async()=>READY_DETAIL(),transition:async(id,status)=>{calls.push([id,status]);return true;}},
      }},
    });
    env.window.runTaskBalanceCheck=null;
    env.call('_tdeWritesForTask',5);
    function tick() {
      assert.equal(timers.size,1);
      const [fn]=timers; timers.delete(fn);
      return fn();
    }
    return {env,nodes,calls,tick};
  }

  await test('Q086 最后一格录入真零、清空、再录入后向导第三步和顶栏一致，可交接本机确认', async()=>{
    const {env,nodes,calls,tick}=editorProgress();
    const detail=READY_DETAIL();
    detail.process_metric_values[0].actual_value=null;
    env.window.api.task.getDetail=async()=>detail;
    const step=env.call('_renderWizardStep3',5,detail);
    assert.match(step,/尚缺/);
    for (const value of [0,null,2]) {
      assert.equal(await env.call('updateMetricNumeric',1,'actual',value===null?'':String(value)),true);
      detail.process_metric_values[0].actual_value=value;
      await tick();
      assert.equal(nodes.editorRibbonInline.innerHTML.includes('tde.submitTaskForReview'),value!==null);
      assert.equal(nodes.editorStepperWrap.innerHTML,nodes.editorRibbonInline.innerHTML);
      assert.match(nodes.editorWizardReadiness.innerHTML,value===null?/尚缺/:/必填项已齐全/);
      assert.equal(nodes.editorWizardSubmit.disabled,value===null);
    }
    assert.equal((await env.call('submitTaskForReview',5)).step,'local');
    assert.deepEqual(calls,[['write',0],['write',null],['write',2],[5,'ready_for_review'],['local',5]]);
  });

  await test('Q086 切任务、换人、离页、重进、锁定后，慢返回不改写另一页的提交入口',async()=>{
    for(const mode of ['task','actor','page','root','locked']) {
      const {env,nodes,tick}=editorProgress();
      let resolve;
      env.window.api.task.getDetail=()=>new Promise(done=>{resolve=done;});
      await env.call('updateMetricNumeric',1,'actual','0');
      const pending=tick();
      if(mode==='task')env.context.currentEditTaskId=8;
      if(mode==='actor')env.context.currentUserInfo={id:8,role:'operator'};
      if(mode==='page')env.context.currentPage='page-task-center';
      if(mode==='root')nodes.editorScrollContainer={dataset:{}};
      if(mode==='locked')nodes.editorScrollContainer.dataset.taskInputsLocked='1';
      nodes.editorRibbonInline.innerHTML=nodes.editorWizardReadiness.innerHTML=nodes.editorBannerWrap.innerHTML='other';
      resolve(READY_DETAIL());await pending;
      for(const el of [nodes.editorRibbonInline,nodes.editorWizardReadiness,nodes.editorBannerWrap])assert.equal(el.innerHTML,'other',mode);
    }
  });

  await test('Q099 新值先回、旧值后回，不能恢复已被清空的提交资格',async()=>{
    const {env,nodes,tick}=editorProgress();
    let resolve;
    env.window.api.task.getDetail=()=>new Promise(done=>{resolve=done;});
    await env.call('updateMetricNumeric',1,'actual','0');
    const old=tick();
    await env.call('updateMetricNumeric',1,'actual','');
    env.window.api.task.getDetail=async()=>({...READY_DETAIL(),process_metric_values:[]});
    await tick();
    resolve(READY_DETAIL());await old;
    assert.doesNotMatch(nodes.editorRibbonInline.innerHTML,/tde.submitTaskForReview/);
    assert.match(nodes.editorWizardReadiness.innerHTML,/尚缺/);
    assert.equal(nodes.editorWizardSubmit.disabled,true);
  });

  await test('Q086 读取异常或错号只重查当前稿，不重写末格、不代提交',async()=>{
    for(const mode of ['error','wrong','malformed']) {
      const {env,nodes,tick,calls}=editorProgress();
      env.window.api.task.getDetail=async()=>{
        if(mode==='error')throw Error('test only');
        if(mode==='malformed')return {...READY_DETAIL(),device_areas:[{}],process_metric_values:[null]};
        const other=READY_DETAIL();other.task.id=6;return other;
      };
      await env.call('updateMetricNumeric',1,'actual','2');
      await tick();
      assert.match(nodes.editorRibbonInline.innerHTML,/重试/);
      assert.equal(nodes.editorWizardSubmit.disabled,true);
      assert.match(nodes.editorWizardReadiness.innerHTML,/读取任务数据失败/);
      env.window.api.task.getDetail=async()=>READY_DETAIL();
      env.actions['tde.retryReadiness'](5);
      await tick();
      assert.match(nodes.editorRibbonInline.innerHTML,/tde.submitTaskForReview/);
      assert.equal(nodes.editorWizardSubmit.disabled,false);
      assert.deepEqual(calls,[['write',2]]);
    }
  });

  await test('Q086 输入被拒或格式错误不能承接旧就绪提示；改正后可正常到第三步',async()=>{
    for(const mode of ['invalid','failed']) {
      const {env,nodes,tick}=editorProgress();
      const write=env.window.api.process.updateMetricValue;
      if(mode==='failed')env.window.api.process.updateMetricValue=async()=>false;
      assert.equal(await env.call('updateMetricNumeric',1,'actual',mode==='invalid'?'1,5':'1'),false);
      assert.equal(nodes.editorWizardSubmit.disabled,true);
      assert.match(nodes.editorWizardReadiness.innerHTML,/有输入未保存/);
      env.window.api.process.updateMetricValue=write;
      await env.call('updateMetricNumeric',1,'actual','1.5');
      await tick();
      assert.equal(nodes.editorWizardSubmit.disabled,false);
      assert.match(nodes.editorWizardReadiness.innerHTML,/必填项已齐全/);
    }
  });

  await test('⑩ 本地路由 → 走本地分析确认，不弹脱敏预览、不选模型、不直接调用', async () => {
    const { env, log } = boot({ policy: 'local_only' });
    const r = await env.call('startTaskAnalysis', 5);
    assert.strictEqual(r.step, 'local');
    assert.deepStrictEqual([log.local, log.preview, log.choose, log.calls.length], [1, 0, 0, 0]);
  });

  await test('03-A 零外发只随任务锁和明确启用的本机模型，在不改任务的前提下走本机确认', async () => {
    const pc = { id: 'pc', enabled: true, provider_type: 'local', local_loopback: true };
    const lan = { ...pc, id: 'lan', local_loopback: false, is_default: true };
    const second = { ...pc, id: 'pc2' };
    const make = (policy = 'local_only') => {
      const detail = READY_DETAIL('draft');
      detail.task.forced_routing_policy = policy;
      detail.process_metric_values[0].is_external_send = 0;
      return detail;
    };
    let touched = 0;
    const run = async (detail, providers, policy = 'cloud_only') => {
      const { env, log } = boot({ detail, policy, providers,
        previewFull: async () => { touched++; throw new Error('forced preview failure'); } });
      const result = await env.call('startTaskAnalysis', 5);
      await flush();
      assert.strictEqual(log.calls.length + log.choose + log.updates.length, 0);
      return { result, log };
    };
    for (const providers of [[lan, pc], [second, { ...pc, is_default: true }]]) {
      const { result, log } = await run(make(), providers);
      assert.strictEqual(result.step, 'local');
      assert.strictEqual(log.transitions.length, 1);
      assert.strictEqual(log.boundId, 'pc');
      assert.strictEqual(log.local, 1);
      assert.strictEqual(log.preview, 0);
    }
    for (const providers of [[], [lan], [{ ...pc, enabled: false }], [{ ...pc, provider_type: 'cloud' }],
        [pc,second], [{ ...pc, is_default: true }, { ...second, is_default: true }]]) {
      const { result, log } = await run(make(), providers);
      assert.strictEqual(result.step, 'local-provider');
      assert.strictEqual(log.transitions.length + log.local + log.preview, 0);
    }
    const retry = make(); retry.task.task_status = 'analysis_failed';
    const again = await run(retry, [pc]);
    assert.strictEqual(again.result.step, 'local');
    assert.strictEqual(again.log.boundId, 'pc');
    assert.strictEqual(again.log.transitions.length, 0);
    const missing = make(); missing.process_metric_values = [];
    for (const detail of [missing, make(null), make('cloud_only'), make('hybrid')]) {
      const { result, log } = await run(detail, [pc], 'local_only');
      assert.strictEqual(result.step, 'readiness');
      assert.strictEqual(log.transitions.length + log.local, 0);
    }
    assert.strictEqual(touched, 0);
    const cloud = make('cloud_only'); cloud.process_metric_values[0].is_external_send = 1;
    const external = await run(cloud, [pc], 'local_only');
    assert.strictEqual(external.result.step, 'policy-preview');
    assert.strictEqual(external.log.local, 0);
    assert.strictEqual(touched, 1);
  });

  await test('⑪ 接线：结果卡「开始分析/先看看数据」、草稿行主按钮、编辑器同一入口，编辑器不留第二份就绪判定', async () => {
    const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
    const panel = read('src/renderer/pages/data-gateway/operator-import-panel.js');
    assert.ok(/op\.startAnalysis[\s\S]{0,200}开始分析/.test(panel) && /op\.viewTaskData[\s\S]{0,200}先看看数据/.test(panel), '交接结果卡缺少「开始分析 / 先看看数据」');
    const center = read('src/renderer/pages/page-task-center.js');
    assert.ok(/st === 'draft'\) primary = [^\n]*task\.startAnalysis[^\n]*开始分析/.test(center), '草稿行主按钮应是「开始分析」');
    assert.ok(/'task\.startAnalysis': function \(tid\) \{ return window\.startTaskAnalysis\(tid\); \}/.test(center));
    const editor = read('src/renderer/pages/page-task-data-editor.js');
    assert.ok(/return window\.startTaskAnalysis\(taskId\)/.test(editor), '编辑器「提交分析」应走同一入口');
    assert.ok(!/function _computeSubmissionReadiness/.test(editor), '编辑器里不得再保留第二份就绪判定');
    const readiness = read('src/renderer/pages/task-readiness.js');
    assert.ok(/function _computeSubmissionReadiness\(detail\)/.test(readiness));
    const html = read('src/renderer/index.html');
    const at = html.indexOf('pages/task-readiness.js');
    for (const later of ['pages/page-task-center.js', 'pages/data-gateway/operator-import-panel.js', 'pages/page-task-data-editor.js']) {
      assert.ok(at > 0 && at < html.indexOf(later), `task-readiness.js 必须先于 ${later} 加载`);
    }
  });

  await test('T9_SINGLE_CLOUD_WITH_OFFLINE_LICENSE_ALWAYS_SHOWS_METHOD_CHOICE', async()=>{
    const x=boot({offline:true});await x.env.window.startTaskAnalysis(5);
    assert.equal(x.log.choose,1);assert.equal(x.log.calls.length,0);
  });
  console.log(`[V68-S1-START-ANALYSIS] ${passed}/${passed + failed} 通过`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
