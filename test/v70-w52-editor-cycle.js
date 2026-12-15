'use strict';
// Q191 editor only. Real DOM, action dispatch, modal and page; synthetic IPC, offline.
const {chromium} = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const source = name => fs.readFileSync(path.join(__dirname,'../src/renderer',name+'.js'),'utf8');
const app=source('app');
const fragment=(a,b)=>app.slice(app.indexOf(a),app.indexOf(b,app.indexOf(a)));
(async()=>{
  const browser=await chromium.launch(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{});
  try {
    const page=await browser.newPage({offline:true});
    const errors=[];
    page.on('pageerror', e=>errors.push(e.message));
    await page.setContent('<div id="app"><div id="editorScrollContainer"></div></div>');
    await page.evaluate(()=>{
      Object.assign(window,{GwFeatureModules:{taskDataEditorState:{get:()=>null}},
        currentUserInfo:{id:7},currentEditTaskId:1,currentPage:'page-task-data-editor',
        _modalEscHandler:null,_capModalVersion:0,_capPrompt:null,_focusTrapLastEl:null,_focusTrapEl:null,
        t:s=>s,icon:()=>'',isoHoursDiff:()=>0,cycleTypeLabel:s=>s,showToast:(s,k)=>messages.push([s,k])});
    });
    for(const script of [source('pages/ui-components'),fragment('var FOCUSABLE_SELECTORS','function showConfirmModal')+
        fragment('function escapeHtml(str)','window.escapeHtml ='),source('pages/page-task-data-editor')]){
      await page.addScriptTag({content:script});
    }
    assert.deepEqual(errors,[]);
    await page.evaluate(()=>{
      window.mount=async (init={})=>{
        document.querySelectorAll('dialog').forEach(_destroyModalNow);
        document.getElementById('app').removeAttribute('inert');
        document.getElementById('app').innerHTML='<div id="editorScrollContainer"></div>';
        Object.assign(window,{currentUserInfo:{id:7},currentEditTaskId:1,messages:[],requests:[],writes:[],refreshes:0,
          task:{id:1,process_code:'A',cycle_id:null,cycle_phase_hours:null},mode:'ok',listMode:'ok',...init});
        const a={node_name:'A <b>',node_id:'a',cycle_type:'run',cycle_no:4,cycle_id:4,started_at:'2026-01-01'};
        const b={...a,node_name:'B',node_id:'b',cycle_no:6,cycle_id:6};
        window.scheduleStepperRefresh=()=>{refreshes++;};
        window.api={
          task:{
            getDetail:async()=>{if(mode==='refresh'&&writes.length)throw Error();return {task:{...task}};},
            update:async(id,p)=>{
              writes.push([id,p]); if(mode==='slow')await new Promise(r=>{window.resume=r;});
              if(mode==='reject')return {ok:false,errorCode:'TASK_CYCLE_UNAVAILABLE'};
              if(mode==='frozen')return {ok:false,errorCode:'TASK_INPUTS_FROZEN'};
              if(mode==='throw')throw Error();
              if(mode==='wrong')return {...task,...p,id:77};
              if(mode==='bad')return {...task,...p,ok:false};
              if(mode==='null')return null;
              task={...task,...p};return {...task};
            }
          },cycle:{
            getContext:async()=>({ok:true,data:{...a,cycle_phase_hours:task.cycle_phase_hours}}),
            listInProgress:async code=>{
              requests.push(code||'*');if(listMode==='hold')await new Promise(r=>{window.continueList=r;});
              if(listMode==='denied')return {ok:false,errorCode:'ENTITY_ACCESS_DENIED'};
              return {ok:true,data:listMode==='empty'?[]:code==='A'?[a]:[a,b]};
            }
          }
        };
        const detail={task};await _loadEditorCycleData(detail);
        document.getElementById('editorScrollContainer').innerHTML=_buildCycleAssociationCard(detail);
      };
      window.clickAction=name=>document.querySelector('[data-action="tde.'+name+'"]').click();
      window.openCycle=async()=>{clickAction('editorOpenCycleAssocModal');await new Promise(r=>setTimeout(r,10));};
      window.choose=()=>{
        const sel=document.querySelector('#editorCycleAssocSelect');sel.value='4';sel.dispatchEvent(new Event('change',{bubbles:true}));
        document.querySelector('#editorCycleAssocHours').value='0';
      };
      window.saveCycle=()=>clickAction('editorSaveCycleAssoc');
    });
    const run=fn=>page.evaluate(fn);
    const linked={id:1,process_code:'A',cycle_id:4,cycle_phase_hours:0};
    const reset=(opts={})=>page.evaluate(x=>mount(x),opts);
    const act=async()=>run(async()=>{await openCycle();choose();saveCycle();});
    const result=async()=>run(()=>({writes,messages,refreshes,requests,open:!!document.querySelector('dialog[open]:not(.closing)')}));
    let failed=0;
    async function check(name,action){
      try{await action();console.log('PASS',name);}
      catch(e){failed++;console.error('FAIL',name,e.message);}
    }
    await check('named choices only, escaped node label',async()=>{
      await reset();await run(()=>openCycle());
      assert.deepEqual(await run(()=>requests),['A','A']);
      assert.deepEqual(await run(()=>[...document.querySelectorAll('option')].map(x=>x.value)),['','4']);
      assert.match(await page.locator('select').innerText(),/A <b>/);
    });
    await check('no fallback for absent process',async()=>{
      await reset({task:{...linked,process_code:null,cycle_id:null}});
      assert.deepEqual(await run(()=>requests),[]);
    });
    await check('read denial is not an empty list',async()=>{
      await reset();await run(()=>{listMode='denied';return openCycle();});
      const r=await result();assert.equal(r.open,false);assert.match(r.messages.at(-1)[0],/无法读取/);
    });
    await check('empty is distinct',async()=>{
      await reset();await run(()=>{listMode='empty';return openCycle();});
      assert.match((await result()).messages.at(-1)[0],/暂无可关联/);
    });
    for(const mode of ['reject','frozen','throw','wrong','bad','null']){
      await check('save refuses '+mode,async()=>{
        await reset({mode});await act();const r=await result();
        assert.ok(r.open);assert.equal(r.refreshes,0);assert.equal(r.writes.length,1);assert.notEqual(r.messages.at(-1)[1],'success');
      });
    }
    await check('unlink refuses frozen task',async()=>{
      await reset({mode:'frozen',task:linked});await run(()=>clickAction('editorClearCycleAssoc'));
      const r=await result();assert.equal(r.writes.length,1);assert.equal(r.refreshes,0);assert.notEqual(r.messages.at(-1)[1],'success');
    });
    await check('zero, raw task receipt and explicit unlink',async()=>{
      await reset();await act();let r=await result();
      assert.deepEqual(r.writes,[[1,{cycle_id:4,cycle_phase_hours:0}]]);assert.equal(r.refreshes,1);
      assert.equal(r.open,false);assert.equal(r.messages.at(-1)[1],'success');
      await run(()=>{document.querySelectorAll('dialog').forEach(_destroyModalNow);clickAction('editorClearCycleAssoc');});
      r=await result();assert.deepEqual(r.writes.at(-1),[1,{cycle_id:null,cycle_phase_hours:null}]);assert.equal(r.refreshes,2);
    });
    await check('saved but refresh failed',async()=>{
      await reset({mode:'refresh'});await act();const r=await result();
      assert.equal(r.open,false);assert.equal(r.writes.length,1);
      assert.equal(r.messages.at(-1)[1],'warning');assert.match(r.messages.at(-1)[0],/刷新/);
    });
    await check('late read after task change',async()=>{
      await reset();await run(()=>{listMode='hold';clickAction('editorOpenCycleAssocModal');});
      await run(()=>{currentEditTaskId=9;continueList();});
      assert.equal((await result()).open,false);
    });
    for(const change of ['task','actor','modal','root']){
      await check('late save: '+change,async()=>{
        await reset({mode:'slow'});await act();await page.evaluate(which=>{
          saveCycle();
          if(which==='task')currentEditTaskId=8;
          if(which==='actor')currentUserInfo={id:7};
          if(which==='modal')showModal('new','new');
          if(which==='root')document.getElementById('editorScrollContainer').outerHTML='<div id="editorScrollContainer"></div>';
          resume();
        },change);
        const r=await result();assert.equal(r.writes.length,1);assert.equal(r.refreshes,0);assert.deepEqual(r.messages,[]);
        if(change==='modal')assert.equal(r.open,true);
      });
    }
    assert.deepEqual(errors,[]);assert.equal(failed,0);
    console.log('Q191 EDITOR synthetic controls OK',browser.version());
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
