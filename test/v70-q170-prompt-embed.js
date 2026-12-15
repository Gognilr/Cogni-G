'use strict';
// 真实页面脚本、审计宿主和事件委托；只用合成 DOM 与内存 IPC，不启动主进程。
const { chromium } = require('playwright');
const path = require('node:path');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch(process.platform === 'win32' ? {channel:'msedge'} : {});
  try {
    const page = await browser.newPage({offline:true});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setContent('<main id="page-audit-center"><div class="content"></div></main><main id="page-prompt-center"><div class="content"></div></main>');
    await page.evaluate(() => {
      const templates = ['A','B'].map(c => ({template_code:c,template_name:'模板'+c,task_type:'dummy',active_version_no:'v2'}));
      const empty = async () => [];
      const fixture = {
        templates, calls:0, sent:[], restored:[], toasts:[], token:'synthetic',
        extra:'\n附加 </textarea><i id="injection"> & " \n  ',
        version:(code,v) => ({template_code:code,version_no:v,role_prompt:'角色',task_prompt:'任务',data_prompt:'数据',
          reasoning_prompt:'推理',output_prompt:'只读',extra_prompt:fixture.extra})
      };
      Object.assign(window,{
        fixture, auditCenterTab:'prompt', currentPage:'page-audit-center', taskTypeLabels:{}, currentOperatorName:'synthetic', currentUserInfo:{id:7,role:'admin'},
        promptCenterState:{templates:[],versions:[],selectedTemplate:null,diffVersions:[]},
        t:s=>s, icon:()=>'', formatUtcDate:()=>'', ensureFieldMeta:async()=>{}, gwApiErr:()=> '模拟失败',
        getPageContentEl:()=>document.querySelector('#'+window.currentPage+' .content'),
        showSkeleton:el=>el.replaceChildren(), showToast:message=>fixture.toasts.push(message),
        escapeHtml:s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;'),
        closeDrawer:()=>document.querySelector('#mainDrawer')?.remove(),
        showDrawer:(title,body,footer)=>{
          window.closeDrawer();
          const drawer=document.createElement('aside');
          drawer.id='mainDrawer';
          drawer.innerHTML=body+footer;
          document.body.append(drawer);
        },
        requestCapabilityToken:async cap=>cap==='prompt.activate'?fixture.token:null,
        api:{
          audit:{listDesensitizationRules:empty,listStrategyTemplates:empty,listTemplateActivations:empty},
          prompt:{
            listTemplates:async()=>{ fixture.calls++; return templates; },
            getTemplateDetail:async code=>({...templates.find(t=>t.template_code===code)}),
            listVersions:async code=>Array.from({length:13},(_,i)=>({version_no:'v'+(i+1),version_note:code+'-'+(i+1),is_system_seed:i===0})),
            getVersionWinRates:empty,
            getFactoryNotices:async()=>({ok:true,data:[{template_name:'合成升级'}]}),
            ackFactoryNotices:async()=>({ok:true}),
            getVersionDetail:async(code,v)=>fixture.version(code,v),
            getProcessDomainBlock:async()=>({ok:true,data:['甲','乙'].map(c=>({process_code:c,process_name:c,prompt_domain_block:c+'正文'}))}),
            restoreFactory:async(code,token)=>{
              fixture.restored.push([code,token]);
              templates.find(t=>t.template_code===code).active_version_no='v1';
              return {ok:true};
            },
            createVersion:async data=>{fixture.sent.push(data);return {...data,id:14,version_no:'v14',extra_prompt:data.extra_prompt||null};}
          }
        }
      });
    });
    for (const file of ['ui-components','page-prompt-center','page-audit-center']) {
      await page.addScriptTag({path:path.join(__dirname,'../src/renderer/pages',file+'.js')});
    }
    await page.evaluate(async () => {
      const check=(condition,label)=>{if(!condition)throw new Error(label);};
      const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
      const find=selector=>getPageContentEl().querySelector(selector);
      const click=async(action,i=0)=>{
        const el=document.querySelectorAll('[data-action="prompt.'+action+'"]')[i];
        check(el && !el.disabled,action);
        el.click();
        await tick();
      };
      await renderAuditCenter();
      const shell=find('.audit-tabs');
      check(shell && find('#pcRight').textContent.includes('模板A') && find('[role=status]').textContent.includes('合成升级'),'mount');
      await click('selectTemplate',1);
      await click('toggleDiffVersion');
      await click('versionPageNext');
      check(find('#pcRight').textContent.includes('B-13') && fixture.calls===1,'page next without reload');
      await click('versionPagePrev');
      check(find('#pcRight input').checked,'keep diff');
      fixture.token=null;
      await click('restoreFactory');
      check(!fixture.restored.length,'cancel token');
      fixture.token='synthetic';
      await click('restoreFactory');
      check(JSON.stringify(fixture.restored)==='[["B","synthetic"]]' && !find('[data-action="prompt.restoreFactory"]') &&
        find('#pcRight').textContent.includes('模板B') && shell===find('.audit-tabs'),'restore B inside shell');
      await click('switchTab',1);
      const select=find('#domainProcessSelect');
      select.value='乙';
      select.dispatchEvent(new Event('change',{bubbles:true}));
      check(find('#domainBlockTextarea').value==='乙正文','select process');
      find('#domainBlockTextarea').value='未保存';
      await click('ackFactoryNotices');
      check(!find('[role=status]') && find('#domainBlockTextarea').value==='未保存','ack without resetting domain');
      await click('switchTab');
      check(find('#pcRight').textContent.includes('模板B'),'back to B');
      await click('showCreateVersionModal');
      const extra=document.getElementById('cvExtra');
      check(extra.value===fixture.extra && !document.getElementById('injection') && document.getElementById('cvOutput').readOnly,'preserve escaped extra');
      extra.value+='增补';
      await click('createVersion');
      const sent=fixture.sent[0];
      check(fixture.sent.length===1 && sent.template_code==='B' && sent.extra_prompt===fixture.extra+'增补' &&
        sent.output_prompt==='只读' && sent.role_prompt==='角色' && sent.reasoning_prompt==='推理' &&
        sent.task_prompt==='任务' && sent.data_prompt==='数据','six sections');
      check(!document.getElementById('mainDrawer') && fixture.toasts.at(-1)==='版本创建成功','verified row');
      const create=api.prompt.createVersion;
      const field=id=>document.getElementById(id);
      const save=()=>createPromptVersion('B');
      const row=data=>({...data,id:15,version_no:'v15',extra_prompt:data.extra_prompt||null});
      let release, attempts=0;
      api.prompt.createVersion=data=>new Promise(resolve=>{ attempts++; release=r=>resolve(r===true?row(data):r); });
      await click('showCreateVersionModal');
      const draftDrawer=field('mainDrawer');
      field('cvNote').value='备注';
      field('cvTask').value='原稿';
      field('cvData').disabled=true;
      await click('createVersion');
      check([...draftDrawer.querySelectorAll('input,textarea,[data-action="prompt.createVersion"]')].every(el=>el.disabled),'lock all draft controls');
      await save();
      check(attempts===1,'double submit');
      release({ok:false,error:'bad input'}); await tick();
      check(draftDrawer===field('mainDrawer') && field('cvTask').value==='原稿' && !field('cvTask').disabled &&
        field('cvData').disabled && !field('cvExtra').disabled && field('cvOutput').readOnly,'failed save keeps draftDrawer state');
      for(const mutate of [()=>null,()=>({}),()=>({ok:true}),()=>{throw Error('offline');},
        ...Object.entries({id:0,version_no:'v0',template_code:'A',role_prompt:'other',task_prompt:null,data_prompt:'other',
          reasoning_prompt:'other',output_prompt:'other',extra_prompt:null,version_note:null}).map(([k,v])=>data=>({...data,[k]:v})),
        data=>({...data,version_no:'v12'})]) {
        api.prompt.createVersion=async data=>mutate(row(data));
        let n=fixture.toasts.length;
        await save();
        check(fixture.toasts.length===n+1 && fixture.toasts.at(-1).includes('先刷新版本列表核对') &&
          field('mainDrawer')===draftDrawer && field('cvTask').value==='原稿','unconfirmed: retain and warn');
      }
      api.prompt.createVersion=data=>new Promise(resolve=>{ attempts++; release=()=>resolve(row(data)); });
      const late=save();
      closeDrawer();
      await click('showCreateVersionModal');
      const replacement=field('mainDrawer'), toastCount=fixture.toasts.length;
      await save();
      check(attempts===2,'second drawer during same save cannot duplicate');
      release(); await late;
      check(field('mainDrawer')===replacement && fixture.toasts.length===toastCount,'old save left new drawer untouched');
      const oldActor=save();
      currentUserInfo={id:7,role:'admin'};
      release(); await oldActor; await save();
      check(attempts===3 && field('mainDrawer')===replacement && fixture.toasts.length===toastCount,'new login cannot resume draft');
      closeDrawer();
      api.prompt.createVersion=create;
      await click('showCreateVersionModal');
      field('cvExtra').value=''; field('cvTask').value='';
      await click('createVersion');
      check(!field('mainDrawer') && fixture.toasts.at(-1)==='版本创建成功','nullable extra and note; empty task');
      api.prompt.getVersionDetail=async()=>null;
      await click('showCreateVersionModal');
      check(!document.getElementById('mainDrawer') && fixture.toasts.at(-1)==='获取版本详情失败','no blank fallback');
      let resolveOld;
      api.prompt.getVersionDetail=()=>new Promise(resolve=>{resolveOld=resolve;});
      const opening=showCreateVersionModal('B');
      await selectPromptTemplate('A');
      resolveOld(fixture.version('B','v1'));
      await opening;
      check(!document.getElementById('mainDrawer'),'stale prefill');
      const original=api.prompt.getTemplateDetail;
      api.prompt.getTemplateDetail=code=>code==='B'?new Promise(resolve=>{resolveOld=resolve;}):original(code);
      const slow=selectPromptTemplate('B');
      await selectPromptTemplate('A');
      resolveOld(fixture.templates[1]);
      await slow;
      check(find('#pcRight').textContent.includes('模板A') && promptCenterState.selectedTemplate.template_code==='A','late detail');
      api.prompt.getTemplateDetail=original;
      api.prompt.getProcessDomainBlock=()=>new Promise(resolve=>{resolveOld=resolve;});
      await click('switchTab',1);
      await click('switchTab');
      resolveOld({ok:true,data:[{process_code:'stale'}]});
      await tick();
      check(!_domainProcessList.some(row=>row.process_code==='stale') && find('.audit-tabs')===shell,'late process');
      api.prompt.restoreFactory=()=>new Promise(resolve=>{resolveOld=resolve;});
      await click('restoreFactory');
      currentPage='page-prompt-center';
      await renderPromptCenter();
      const standalone=find('#pcRight');
      resolveOld({ok:true});
      await tick();
      check(standalone && standalone===find('#pcRight') && shell.isConnected && find('#pcLeft'),'stale restore and standalone');
    });
    assert.deepEqual(errors,[]);
    console.log('PASS Q170 audit shell, paging, restore, process, six sections, stale responses and standalone');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
