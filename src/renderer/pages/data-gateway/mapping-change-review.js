/* Mapping changes are permissioned by the main process. Viewing a preview never writes. */
(function () {
  'use strict';
  var current = null;
  function el(tag, value, cls) {
    var n = document.createElement(tag);
    if (value !== undefined && value !== null) n.textContent = String(value);
    if (cls) n.className = cls;
    return n;
  }
  function stateLabel(s) {
    return ({ PENDING: t('待审批'), APPROVED: t('已批准'), REJECTED: t('已驳回'), WITHDRAWN: t('已撤回') })[s] || t('未知状态');
  }
  function entryLabel(e) {
    return ({STUDIO:t('来源档案'), EXCEPTION:t('映射例外'), RECEIPT:t('导入回执')})[e] || t('未知来源');
  }
  function data(r) {
    if (!r || r.ok !== true || !r.data) throw new Error(gwApiErr(r, t('读取或提交失败，请重试')));
    return r.data;
  }
  function focus(s) { if (current === s) s.title.focus(); }
  function busy(s, on) {
    s.busy = on; s.dialog.setAttribute('aria-busy', String(on));
    s.dialog.querySelectorAll('button').forEach(function(b){ b.disabled = on; });
  }
  function act(s, fn) {
    return async function() {
      if (current !== s || s.busy) return;
      busy(s, true); s.error.textContent = '';
      try { await fn(); }
      catch (e) { if (current === s) s.error.textContent = gwApiErr(e, t('读取或提交失败，请重试')); }
      finally { if (current === s) busy(s, false); }
    };
  }
  function button(s, label, fn, primary) {
    var b = el('button',label,primary ? 'gw-btn primary' : 'gw-btn');
    b.type = 'button'; b.addEventListener('click',act(s,fn)); return b;
  }
  function clear(s) {
    s.body.replaceChildren(); s.footer.replaceChildren(); s.error.textContent = '';
    s.footer.append(button(s,t('关闭'),function(){done(s);}));
  }
  function done(s) {
    if (current !== s) return;
    current = null; s.dialog.close(); s.dialog.remove();
    if (s.anchor && s.anchor.isConnected) s.anchor.focus();
    s.resolve(s.last);
  }
  function paragraph(s, words) { s.body.append(el('p',words)); }
  function proof(s, p) {
    paragraph(s, p.mode === 'single_user' ? t('单机档：提交后仍须本人明确确认，才会应用变更。') :
      t('受控档：普通用户可提议。只有具有审批权限的人可以批准，提议本身不改变数据。'));
    var dl=el('dl',null,'data-panel');
    [[t('当前映射版本'),p.base_revision],[t('变化的原始位号'),p.changed_tags.length],
      [t('已扫描回执'),p.scanned_receipts],[t('实际受影响回执'),p.affected_receipts],
      [t('不可核实的回执'),p.unavailable_receipts],[t('受影响任务'),p.affected_tasks]
    ].forEach(function(pair){ dl.append(el('dt',pair[0]),el('dd',pair[1])); }); s.body.append(dl);
    if (p.unavailable_receipts) paragraph(s,t('不可核实的回执不等于无影响。'));
    var list=el('details'); list.append(el('summary',t('查看规则差异及有权查看的任务')));
    var ul=el('ul'); (p.changes||[]).forEach(function(c){
      var kind = c.after === null ? t('移除') : c.before === null ? t('新增') : t('修改');
      ul.append(el('li',kind+' · '+c.raw_tag+'：'+(c.before===null?'∅':c.before)+' → '+(c.after===null?'∅':c.after)));
    });
    var removed=(p.changes||[]).filter(function(c){return c.after===null;}).length;
    if (removed) {
      var warning=el('strong',t('将移除 {n} 条映射。后续导入将不再使用这些规则。',{n:removed}));
      warning.style.color='var(--danger)';s.body.append(warning);
    }
    (p.visible_tasks||[]).forEach(function(task){ul.append(el('li',task.task_name));});
    list.append(ul); s.body.append(list);
  }
  function reason(s, title, initial) {
    var label=el('label',title), input=el('textarea',null,'form-textarea');
    input.maxLength=500; input.value=initial||''; label.append(input); s.body.append(label);
    return function() {
      var v=input.value.trim(); if (!v || v.length>500) { input.focus(); throw Error(t('请填写 1 至 500 字的理由。')); } return v;
    };
  }
  async function readProposal(s,id) {
    var g=data(await window.api.mappingChange.get({proposal_id:id}));
    if (current === s) showProposal(s,g.proposal,g.preview);
  }
  function reload(s,id) {
    return button(s,t('重新读取提议'),function(){return readProposal(s,id);});
  }
  function showProposal(s, p, preview) {
    clear(s); s.title.textContent=t('映射变更提议'); focus(s);
    if (!s.draft) s.footer.append(button(s,t('返回提议列表'),function(){return queue(s);}));
    paragraph(s,entryLabel(p.entry)+' · '+stateLabel(p.status)+' · '+p.proposer_name);
    paragraph(s,t('提议理由')+'：'+p.reason);
    if (p.decision_reason) paragraph(s,t('处理理由')+'：'+p.decision_reason);
    if (p.status === 'APPROVED') {
      paragraph(s,t('映射已批准。生效版本：{v}',{v:p.mapping_revision}));
      if (p.rebind_job_id) paragraph(s,t('已安排回执更新，尚不表示重算完成。'));
    } else if (p.status === 'PENDING') paragraph(s,t('提议尚未生效，没有因本提议安排重算。'));
    else if (p.status === 'REJECTED' || p.status === 'WITHDRAWN') paragraph(s,t('本提议未应用，不会因此安排重算。'));
    if (preview) proof(s,preview);
    if (p.status !== 'PENDING') return;
    s.footer.append(reload(s,p.proposal_id));
    var fresh=!!(preview && !p.stale && preview.preview_hash===p.preview_hash);
    if (p.stale || (preview && !fresh)) paragraph(s,t('原预览已不适用于当前数据。不可批准；请重新预览并另提变更。'));
    if (Array.isArray(p.approval_resource_ids) && p.approval_resource_ids.length && preview && preview.mode==='controlled') {
      var grants=el('details'); grants.append(el('summary',t('审批授权范围')));
      grants.append(el('p',t('管理员可在用户管理的业务职责中，按下列范围授予字段语义批准权限。')));
      p.approval_resource_ids.forEach(function(id){grants.append(el('p',id,'mono'));}); s.body.append(grants);
    }
    var a=p.actions||{}, allowed=(fresh && a.approve) || a.reject || a.withdraw;
    if (!allowed) return;
    var readReason=reason(s,t('处理理由'));
    function decision(kind,label) {
      s.footer.append(button(s,label,async function(){
        var note=readReason(), token;
        if (kind!=='WITHDRAW') {
          token=await stepUp(s);
          if (!token || current!==s) return;
        }
        // No implicit retries on an uncertain write; re-read rights and status.
        var result;
        try {
          result=data(await window.api.mappingChange.decide({
            proposal_id:p.proposal_id,preview_hash:p.preview_hash,decision:kind,reason:note
          },token));
        } catch (e) {
          if (current===s) {
            clear(s); paragraph(s,t('未确认处理结果，请重新读取提议。'));
            s.footer.append(reload(s,p.proposal_id)); focus(s);
          }
          throw e;
        }
        if (current===s) {s.last=result;showProposal(s,result,null);}
      },kind==='APPROVE'));
    }
    if (fresh && a.approve) decision('APPROVE',preview.mode==='single_user' ? t('本人确认并应用') : t('批准并应用'));
    if (a.reject) decision('REJECT',t('驳回提议'));
    if (a.withdraw) decision('WITHDRAW',t('撤回提议'));
  }
  // The existing application step-up helper may open its own native password dialog;
  // dismissal by Escape/title close is cancellation too, not an unresolved decision.
  async function stepUp(s) {
    var pass=null, stop;
    var dismiss=new Promise(function(resolve){stop=resolve;});
    var watch=new MutationObserver(function(){
      var input=document.getElementById('capabilityPasswordInput');
      if (input) pass=input;
      if (pass && !pass.isConnected) stop(null);
    });
    watch.observe(document.body,{childList:true,subtree:true});
    try {
      return await Promise.race([requestCapabilityToken('mapping.change.approve',t('请验证身份以处理映射变更提议')),dismiss]);
    } finally { watch.disconnect(); focus(s); }
  }
  async function start(s) {
    clear(s); s.title.textContent=t('映射变更影响预览'); focus(s);
    paragraph(s,t('正在读取影响范围…'));
    s.footer.append(button(s,t('重新预览'),function(){return start(s);}));
    var p=data(await window.api.mappingChange.preview({draft:s.draft}));
    if (current!==s) return;
    clear(s); proof(s,p);
    if (!p.actions || !p.actions.propose) {paragraph(s,t('当前没有提议权限。')); return;}
    var read=reason(s,t('提议理由'),s.reason);
    s.footer.append(button(s,t('仅提交提议'),async function(){
      var value=read(); s.reason=value;
      // A retry after transport failure reuses both the UUID and the same proposal.
      if (!s.attempt || s.attempt.preview_hash!==p.preview_hash || s.attempt.reason!==value) {
        s.attempt={draft:s.draft,preview_hash:p.preview_hash,reason:value,request_id:crypto.randomUUID()};
      }
      var proposal=data(await window.api.mappingChange.propose(s.attempt));
      if (current!==s) return;
      s.last=proposal;showProposal(s,proposal,null);
      if (proposal.status==='PENDING') await readProposal(s,proposal.proposal_id);
    },true));
    s.footer.append(button(s,t('重新预览'),function(){return start(s);}));
  }
  async function queue(s,cursor) {
    if (!cursor) {s.items=[];s.cursors=[];}
    clear(s); s.title.textContent=t('映射变更提议'); focus(s);
    s.footer.append(button(s,t('刷新提议列表'),function(){return queue(s);}));
    var items=data(await window.api.mappingChange.list(cursor ? {before:cursor.created_at,cursor:cursor.proposal_id,limit:50} : {limit:50})).items;
    if (current!==s) return;
    s.items=s.items.concat(items); if (!s.items.length) paragraph(s,t('当前没有可查看的提议。'));
    if (items.length===50) s.footer.append(button(s,t('加载更多提议'),function(){return queue(s,items[items.length-1]);}));
    s.items.forEach(function(item){
      var row=el('div',null,'data-panel'); row.append(el('span',entryLabel(item.entry)+' · '+stateLabel(item.status)+' · '+item.proposer_name+' · '+item.reason+' '),
        button(s,t('查看提议'),function(){return readProposal(s,item.proposal_id);})); s.body.append(row);
    });
  }
  function open(draft, initialReason) {
    if (current) return Promise.resolve(null);
    return new Promise(function(resolve){
      var dlg=el('dialog',null,'gw-dialog'), title=el('h3'), header=el('div',null,'modal-header');
      title.id='mapping-change-title'; title.tabIndex=-1; dlg.setAttribute('aria-labelledby',title.id); header.append(title);
      var s={dialog:dlg,title:title,body:el('div',null,'modal-body'),footer:el('div',null,'modal-footer'),
        error:el('p'),draft:draft,reason:initialReason||'',anchor:document.activeElement,resolve:resolve,last:null,busy:false};
      s.error.setAttribute('role','alert'); var box=el('div',null,'modal modal-lg');
      box.append(header,s.body,s.error,s.footer); dlg.append(box); current=s; document.body.append(dlg);
      dlg.addEventListener('cancel',function(e){e.preventDefault();if (!s.busy) done(s);});
      dlg.addEventListener('keydown',function(e){if(e.key==='Escape'){e.stopPropagation();e.preventDefault();if (!s.busy) done(s);}});
      dlg.showModal(); act(s,function(){return draft ? start(s) : queue(s);})();
    });
  }
  window.GwMappingChangeReview={open:open,list:function(){return open(null);}};
})();
