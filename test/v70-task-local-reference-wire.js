'use strict';

// 最后一次统一回归使用。业务许可、队列和模型服务走真实代码，唯一网络出口换成内存应答。
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { app } = require('electron');
const { buildWorld, dist } = require('./helpers/s4-deduction-world');
const { freshGraphTask } = require('./helpers/v70-fresh-graph-task');

app.whenReady().then(async () => {
  const watchdog = setTimeout(() => { console.error('task-reference wire timeout'); app.exit(1); }, 120000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-local-wire-'));
  let database, context, preview;
  const fetchBefore = global.fetch;
  const requests = [], notices = [];
  const marker = 'fixture-B7g3u6';
  const note = marker + '\n</TASK_LOCAL_REFERENCE> "reference"';
  const absent = value => assert.ok(!JSON.stringify(value).includes(marker), '不得复制任务专属笔记');
  try {
    app.setPath('userData', dir);
    global.fetch = async (url, options) => {
      requests.push({ url, body: options.body, redirect: options.redirect });
      return new Response('synthetic refusal', { status: 400 });
    };
    database = require(dist('main','database'));
    database.initDatabase(path.join(dir, 'synthetic.db'));
    require(dist('services','seed-data')).initializeSeedData();
    const world = buildWorld(), db = world.db;
    db.prepare('UPDATE constraint_rules SET enabled=0').run();
    context = require(dist('main','ipc-context'));
    const user = { id: world.adminId, role: 'admin', username: 's42-admin', display_name: world.actor.name };
    context.setCurrentUser(user);
    const { saveTaskNoteReceipt } = require(dist('services','local-knowledge-provenance'));
    const { captureTaskReferenceOrigin, prepareTaskReferenceAttempt } = require(dist('services','outbound','task-local-reference'));
    const providers = require(dist('services','model-config-service')).modelConfigService;
    const routing = require(dist('repositories','routing-policy-repository')).routingPolicyRepository;
    routing.setConfig({ call_mode:'single', tool_loop_enabled:false }, user.username);
    const queue = require(dist('main','model-queue'));
    const service = require(dist('services','external-model-call-service')).externalModelCallService;
    const cdp = require(dist('services','cdp-export-service')).cdpExportService;
    const makeProvider = (id, type, url) => providers.saveProvider({ id, name:id, provider_type:type,
      vendor:'custom', endpoint_url:url + '/v1/chat/completions', api_key:type === 'cloud' ? 'synthetic-only' : '',
      model_name:'synthetic-local', enabled:true, input_token_limit:65536 });
    const local = makeProvider('wire-loopback','local','http://127.0.0.1:15102');
    const lan = makeProvider('wire-lan','local','http://192.168.5.18:15102');
    const dns = makeProvider('wire-dns','local','http://localhost:15102');
    const cloud = makeProvider('wire-cloud','cloud','https://example.invalid');
    preview = require(dist('main','outbound-preview-approval'));
    const previews = [];
    preview.setOutboundPreviewWindowProvider(() => ({ isDestroyed:()=>false, isMinimized:()=>false, show(){}, focus(){},
      webContents:{ isDestroyed:()=>false, send(channel, r) {
        if (channel !== 'model:outboundPreviewRequired') return;
        previews.push(r);
        preview.resolveOutboundPreviewApproval(r.preview_id, r.task_id, r.can_send ? r.request_sha256 : null);
      } } }));
    const makeTask = (enabled=true) => {
      const taskId = freshGraphTask(world);
      db.prepare("UPDATE analysis_tasks SET task_type='current_optimization',task_status='ready_for_review'," +
        'creator_user_id=?,forced_routing_policy=NULL,outbound_permission=1,analysis_completed_at=NULL WHERE id=?').run(user.id,taskId);
      const saved = db.transaction(() => saveTaskNoteReceipt(db, user, {
        taskId, notes:note, noteType:'other', allowTaskModel:enabled,
      }))();
      assert.equal(saved.taskModelAllowed, enabled);
      return taskId;
    };
    const dispatch = async (id, provider, afterEnqueue) => {
      requests.length = 0;
      let done;
      const complete = new Promise(resolve => { done = resolve; });
      queue.mqInit({ webContents:{ send(channel, payload) {
        notices.push(JSON.stringify(payload));
        if (channel === 'model:callComplete' && payload.taskId === id) done();
      } } });
      assert.equal(queue.mqEnqueue(id, user.display_name, [provider.id]).success, true);
      afterEnqueue?.();
      await complete;
      absent(notices);
      assert.equal(requests.length, 1, '真实队列应到达一次内存传输');
      return requests[0];
    };
    const id = makeTask();
    const live = await dispatch(id, local);
    assert.equal(live.url,local.endpoint_url);
    assert.equal(live.redirect,'error');
    assert.equal(live.body.split(marker).length,2);
    const messages = JSON.parse(live.body).messages;
    absent(messages.filter(m => m.role !== 'user'));
    const userText = messages.find(m => m.role === 'user').content;
    assert.equal(userText.split('</TASK_LOCAL_REFERENCE>').length,2);
    assert.ok(JSON.parse(userText.split('<TASK_LOCAL_REFERENCE>')[1].split('</TASK_LOCAL_REFERENCE>')[0]) === note);
    absent(service.getConfig());
    absent(db.prepare('SELECT * FROM external_call_audits WHERE task_id=?').all(id));
    absent(db.prepare("SELECT detail_json FROM audit_logs WHERE action_target_id=? AND action_code<>'LOCAL_TASK_NOTES_SAVED'").all(id));
    absent(await dispatch(makeTask(false),local));
    // 替换为同一账号的新登录对象也不能继承排队时的授权。
    absent(await dispatch(makeTask(),local,() => { context.setCurrentUser({ ...user }); }));
    context.setCurrentUser(user);
    for (const provider of [lan, dns, cloud]) absent(await dispatch(makeTask(),provider));
    assert.ok(previews.length > 0);
    absent(previews);
    const exportId = makeTask();
    const prepared = await cdp.previewTaskOutbound(exportId, user.display_name);
    assert.ok(prepared);
    absent(prepared);
    const out = path.join(dir,'synthetic.cdp');
    await cdp.exportTaskToPath(exportId,out,{},user.display_name);
    absent(fs.readFileSync(out,'utf8'));
    absent(previews);

    const bind = taskId => {
      const origin = captureTaskReferenceOrigin(taskId,[local.id]);
      const config = providers.buildProviderCallConfig(local);
      assert.ok(origin);
      assert.equal(origin(taskId+1,local.id,()=>config),null);
      const guard = origin(taskId,local.id,()=>config);
      assert.ok(guard);
      return guard;
    };
    const body = JSON.stringify({ model:local.model_name, messages:[{role:'user',content:'synthetic'}] });
    const send = (guard, stage='final_solution', url=local.endpoint_url, data=body) =>
      prepareTaskReferenceAttempt(guard,stage,url,{'Content-Type':'application/json'},data,false);
    const task = makeTask();
    const guard = bind(task);
    for (const stage of ['two_stage_diagnosis','tool_round_1','tool_round_2']) assert.equal(send(guard,stage),null);
    for (const stage of ['final_solution','two_stage_solution','graph_correction_retry_1','truncated_output_retry']) {
      const wire = send(guard,stage);
      assert.equal(wire.body.split(marker).length,2);
      absent(body);
      const errored = wire.filter({ ok:false, responseText:note, thrownError:new Error(note) });
      assert.equal(errored.responseText,null);
      absent(errored.thrownError.message);
      const answer = content => ({ ok:true, responseText:JSON.stringify({ choices:[{message:{content}}] }),
        completion:{ finishReason:'stop', usage:{ provider_debug:note, total_tokens:120 } } });
      absent(wire.filter(answer('{"ok":true}')));
      assert.throws(() => wire.filter(answer(JSON.stringify({ summary:note }))), /受限/);
      assert.throws(() => send(guard,stage,lan.endpoint_url));
    }
    assert.throws(() => send(guard,'final_solution',local.endpoint_url,body.replace('synthetic-local','other')));
    assert.throws(() => send({...guard,tokenLimit:1}));
    const pending = send(guard);
    db.prepare('DELETE FROM task_knowledge_notes WHERE task_id=?').run(task);
    assert.throws(() => send(guard,'truncated_output_retry'));
    assert.throws(() => pending.filter({ok:false}));
    const revoked = bind(makeTask());
    context.setIsAuthenticated(false);
    context.setCurrentUser(user);
    assert.throws(() => send(revoked));
    const moved = bind(makeTask());
    providers.saveProvider({id:local.id,endpoint_url:lan.endpoint_url});
    assert.throws(() => send(moved,'graph_correction_retry_1'));
    console.log('PASS task reference: queue, authorization, isolated wire, retries and no cloud/CDP forwarding');
  } finally {
    clearTimeout(watchdog);
    global.fetch = fetchBefore;
    preview?.setOutboundPreviewWindowProvider(null);
    context?.setCurrentUser(null);
    database?.closeDatabase();
    try { fs.rmSync(dir,{ recursive:true, force:true }); } catch { /* Electron may retain temporary profile handles until exit. */ }
  }
}).then(()=>app.exit(0)).catch(error=>{console.error(error.stack||error);app.exit(1);});
