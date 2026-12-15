'use strict';

// Task return controls: real page methods + renderer-vm with synthetic confirmation and IPC.
const assert = require('node:assert/strict');
const {loadRenderer} = require('./helpers/renderer-vm');

function boot(kind, reply) {
  const state = {calls:[], editors:[], refresh:0, closes:0};
  const env = loadRenderer(['src/renderer/pages/page-task-center.js'], {
    currentPage:'page-task-center', currentUserInfo:{id:17}, currentOperatorName:'A',
    _capModalVersion:1, _capOpenModal:()=>state.dialog,
    closeModal:()=>{state.dialog=null;state.closes++;},
    showConfirmModal:(text,cb)=>{
      state.message=text; state.accept=cb;
      env.context._capModalVersion++;
      state.dialog={};
    },
    openTaskDataEditor:id=>state.editors.push(id),
    window:{api:{task:{transition:async(...args)=>{
      state.calls.push(args);
      if(reply instanceof Error) throw reply;
      return reply;
    }}}},
  });
  // Real app.js closes the confirmation synchronously before invoking its callback.
  state.dialog=kind==='menu'?null:{};
  state.env=env;
  env.context.renderTaskCenter=env.window.renderTaskCenter=()=>{state.refresh++;};
  state.confirm=()=>{
    const cb=state.accept;
    state.dialog=null;
    return cb();
  };
  state.start=()=>{
    if (kind==='offline') {
      env.call('cancelOfflineExport',41);
      assert.match(state.message,/不能收回已导出的文件/);
      return state.confirm();
    }
    return env.call(kind==='edit'?'desensGoBackToEdit':'resetTaskToReview',41);
  };
  return state;
}

(async()=>{
  for (const kind of ['edit','retry','menu','offline']) {
    for (const reply of [new Error('STATE_CONFLICT'),false,null,undefined,1,{ok:true},{ok:false}]) {
      const s=boot(kind,reply);
      await s.start();
      assert.deepEqual(s.editors,[],kind+' must not open an editor after rejection');
      assert.equal(s.refresh,0);
      assert.equal(s.closes,0);
      assert.equal(s.env.toasts.length,1);
      assert.equal(s.env.toasts[0].type,'error');
    }
    const s=boot(kind,true);
    assert.equal(await s.start(),true);
    assert.deepEqual(s.calls,[[41,kind==='edit'?'draft':'ready_for_review','A']]);
    assert.deepEqual(s.editors,kind==='edit'?[41]:[]);
    assert.equal(s.refresh,kind==='edit'?0:1);
    assert.equal(s.closes,kind==='edit'||kind==='retry'?1:0);
    for(const change of [
      x=>{x.env.context.currentUserInfo={id:17};},
      x=>{x.env.context.currentUserInfo.id=99;},
      x=>{x.env.context.currentPage='page-dashboard';},
      x=>{x.env.context._capModalVersion++;x.dialog={};},
      x=>{x.env.context._capModalVersion++;x.dialog=null;},
    ]) {
      let settle;
      const x=boot(kind,new Promise(r=>{settle=r;}));
      const pending=x.start();
      if(kind!=='offline') await x.start();
      change(x);settle(true);await pending;
      assert.equal(x.calls.length,1);
      assert.deepEqual([x.editors.length,x.closes,x.refresh,x.env.toasts.length],[0,0,0,0]);
    }
  }
  for(const change of [x=>{x.env.context.currentUserInfo={id:17};},x=>{x.env.context._capModalVersion++;}]) {
    const s=boot('offline',true);
    s.env.call('cancelOfflineExport',41);change(s);await s.confirm();
    assert.equal(s.calls.length,0);
  }
  const s=boot('edit',true);s.dialog=null;
  await s.start();assert.equal(s.calls.length,0);
  console.log('PASS W52 task return: edit, modal/menu retry, offline confirmation and stale replies');
})().catch(e=>{console.error(e);process.exitCode=1;});
