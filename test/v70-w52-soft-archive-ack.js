'use strict';
// 内存假任务、假 IPC、可控的原窗关闭时刻。不会创建、删除、恢复或修改任何实际任务。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname,'../src/renderer/pages/page-'+name+'.js'),'utf8');
const task = read('task-center'), feedback = read('feedback-center');
function part(text, begin, end) {
  const i = text.indexOf(begin), j = text.indexOf(end, i);
  assert(i >= 0 && j > i, begin);
  return text.slice(i,j);
}
function action(text, key) {
  const line = text.split('\n').find(l => l.includes("'" + key + "':"));
  assert(line, key);
  return line;
}
const script = new vm.Script([
  part(task,'// ── 一键存档','// ── 彻底删除'),
  part(task,'function _taskReviewOwner(', 'function _taskReviewCounts('),
  'window.actions={',
  action(feedback,'fb.softArchive'), action(task,'task.menuSoftArchive'),
  action(task,'task.switchToSoftArchive'), action(task,'task.doSoftArchive'),
  '};'
].join('\n'));
const tick = () => new Promise(resolve => setImmediate(resolve));
function boot(page = 'page-feedback-center') {
  const sends = [], notices = [], reads = [];
  let dialog = null, reply, reject, root = {firstElementChild:{}};
  const env = {
    currentPage:page, currentUserInfo:{id:5}, _capModalVersion:0,
    getPageContentEl:()=>root, closeTaskMenu(){}, escapeHtml:x=>x, t:x=>x,
    gwAction:x=>x, gwApiErr:(e,s)=>e?.error || s,
    showToast:(s,type)=>notices.push(type),
    document:{getElementById:id=>id==='globalModal'?dialog:null},
    _capOpenModal:()=>dialog && !dialog.closing ? dialog : null,
    showModal(_title,_body,footer){
      assert.match(footer,/task.doSoftArchive/);
      env._capModalVersion++;
      const button = {disabled:false};
      dialog = {button, closing:false, contains:b=>b===button, querySelector:()=>button,
        addEventListener(event,fn){assert.equal(event,'close');this.fire=fn;}};
    },
    closeModal(){ if(dialog) dialog.closing = true; },
    renderFeedbackCenter(){ if (!dialog) reads.push('feedback'); },
    renderTaskCenter(){ reads.push('task'); },
    api:{task:{softArchive(id){
      sends.push(id);
      return new Promise((ok,no)=>{reply=ok;reject=no;});
    }}}
  };
  env.window = env;
  script.runInNewContext(env);
  function open(id=7, key='fb.softArchive') { env.actions[key](id,'FAKE'); return dialog; }
  function press(id=7,button=dialog.button) { env.actions['task.doSoftArchive'](id,button); }
  function finish(old) { if (old===dialog) dialog=null; old.fire?.(); }
  return {env,sends,notices,reads,open,press,finish,dialog:()=>dialog,
    replaceRoot:()=>{root = {firstElementChild:{}};},
    resolve:async r=>{reply(r);await tick();},fail:async()=>{reject(Error('fake'));await tick();}};
}
(async()=>{
  for (const [page,key,expected] of [
    ['page-feedback-center','fb.softArchive','feedback'],
    ['page-task-center','task.menuSoftArchive','task'],
    ['page-task-center','task.switchToSoftArchive','task']
  ]) {
    const b=boot(page), d=b.open(7,key);
    b.press(); await b.resolve({success:true});
    assert.equal(d.closing,true,'确认后应关闭原窗');
    assert.deepEqual(b.reads,[]);
    b.press(); b.finish(d);
    assert.deepEqual(b.sends,[7]); assert.deepEqual(b.reads,[expected]);
    assert.deepEqual(b.notices,['success']);
  }
  for(const result of [null,{},[],true,{success:false,error:'fake'},{ok:true},{success:1},
    {success:'true'},{success:true,error:'fake'},{success:true,ok:false},'throw']) {
    const b=boot(), d=b.open();
    b.press(8); b.press(7,{}); assert.deepEqual(b.sends,[]);
    b.press(); b.press(); assert.deepEqual(b.sends,[7]); assert.equal(d.button.disabled,true);
    if(result==='throw') await b.fail(); else await b.resolve(result);
    assert.equal(d.closing,false); assert.equal(d.button.disabled,false);
    assert.deepEqual(b.notices,['error']); assert.deepEqual(b.reads,[]);
    b.press(); await b.resolve({success:true}); b.finish(d);
    assert.deepEqual(b.sends,[7,7]); assert.deepEqual(b.reads,['feedback']);
  }
  const changes = [
    b=>{b.env.currentUserInfo={id:5};}, b=>{b.env.currentUserInfo.id=9;},
    b=>{b.env.currentPage='page-task-center';}, b=>b.replaceRoot(),
    b=>b.open(8), b=>{b.env._capModalVersion++;}
  ];
  for (const change of changes) {
    for (const timing of ['before','pending','closing']) {
      const b=boot(),d=b.open();
      if(timing==='before') {change(b);b.press(7,d.button);assert.deepEqual(b.sends,[]);continue;}
      b.press();
      if(timing==='pending') change(b);
      await b.resolve({success:true});
      if(timing==='closing') change(b);
      else {assert.equal(d.closing,false);assert.deepEqual(b.notices,[]);}
      b.finish(d); assert.deepEqual(b.reads,[]);
      if (b.dialog()) assert.equal(b.dialog().closing,false);
    }
  }
  const b=boot(), d=b.open(); b.press(); b.env.closeModal(); b.finish(d);
  b.open(); if(b.dialog()) { b.press(7,d.button); b.press(); }
  assert.deepEqual(b.sends,[7]); await b.resolve({success:true});
  assert.deepEqual(b.reads,[]); assert.deepEqual(b.notices,[]);
  console.log('PASS 03-AN: 3 routes, 11 failed receipts/retries, 18 stale boundaries, cancellation.');
})().catch(err=>{console.error(err);process.exitCode=1;});
