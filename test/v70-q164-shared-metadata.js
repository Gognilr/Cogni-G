'use strict';
// Q164: the existing shared library lists metadata only. This is not the opt-in task-note channel.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const page = fs.readFileSync(path.join(__dirname, '../src/renderer/pages/page-audit-center.js'), 'utf8');
const source = page.slice(page.indexOf('var DOC_TYPE_LABELS ='), page.indexOf('// B4: 状态记忆', page.indexOf('var DOC_TYPE_LABELS =')));
const doc_uuid = '52ca30f6-e959-4415-b35a-b9376a086581';
const row = {doc_uuid, title: 'shared title', doc_type: 'other', content_full: 'never-render-this'};
function view() {
  const table = {};
  const elements = {knowledgeDocsTableWrapper: table, kdDocType: {value:'other'}, kdTitle: {value:'entry'},
    kdContent: {value:'body', dataset: {}}, kdDevices: {selectedOptions: []}};
  const notices = [];
  const list = async () => ({ok:true, data:[row]});
  const api = {graph:{listNodes: async () => ({ok:true, data:[]})}, knowledge:{listDocs:list}};
  const box = {api, currentUserInfo:{id:1}, _pageVisit:{}, auditCenterTab:'knowledge', currentOperatorName:'test',
    t:k=>k, escapeHtml:String, gwEmpty:m=>m.title, gwAction:a=>a, document:{getElementById:id=>elements[id]},
    showToast:(msg,kind)=>notices.push({msg,kind}), closeModal:()=>{box.closed++;}, closed:0,
    showModal:(_,html)=>{box.modal=html;}, showConfirmModal:(_,fn)=>{box.pending=fn();}};
  box.window=box;
  vm.runInNewContext(source, box);
  return {box, table, store:api.knowledge, notices, elements};
}
test('shared library: genuine empty and failed list differ; content is neither cached nor displayed', async () => {
  const {box,table,store}=view();
  await box._loadKnowledgeDocs();
  assert.match(table.innerHTML, /shared title/);
  box.previewKnowledgeDoc(doc_uuid);
  assert.match(box.modal,/未授权预览正文/);
  assert.doesNotMatch(JSON.stringify(box._kdDocCache)+box.modal+table.innerHTML,/never-render-this/);
  for(const reply of [{ok:false,data:[]},{ok:true,data:[row,row]},null]) {
    store.listDocs=async()=>reply;
    await box._loadKnowledgeDocs();
    assert.match(table.innerHTML,/audit.kdRetry/);
    assert.equal(Object.keys(box._kdDocCache).length,0);
  }
  store.listDocs=async()=>({ok:true,data:[]});
  await box._loadKnowledgeDocs();
  assert.match(table.innerHTML,/暂无文档/);
});
test('shared library: a stale list cannot render under the next identity', async () => {
  const {box,table,store}=view();
  let finish;
  store.listDocs=()=>new Promise(resolve=>{finish=resolve;});
  const loading=box._loadKnowledgeDocs();
  box.currentUserInfo={id:2};
  finish({ok:true,data:[row]});
  await loading;
  assert.doesNotMatch(table.innerHTML,/shared title/);
  assert.equal(Object.keys(box._kdDocCache).length,0);
});
test('shared library: confirmation needs a real id; late save cannot close another visit', async () => {
  const {box,store,notices,elements}=view();
  await box.showAddKnowledgeDocModal();
  for(const reply of [{ok:false,data:{doc_uuid}},{ok:true,data:{}},null]) {
    store.addDoc=async()=>reply;
    await box.saveKnowledgeDoc();
    assert.equal(box.closed,0);
    assert.equal(notices.at(-1).kind,'error');
    assert.equal(elements.kdContent.disabled,false);
  }
  store.addDoc=async()=>({ok:true,data:{doc_uuid}});
  await box.saveKnowledgeDoc();
  assert.equal(box.closed,1);
  assert.equal(notices.at(-1).kind,'success');
  await box.showAddKnowledgeDocModal();
  const count=notices.length;
  let finish;
  store.addDoc=()=>new Promise(resolve=>{finish=resolve;});
  const pending=box.saveKnowledgeDoc();
  box._pageVisit={};
  finish({ok:true,data:{doc_uuid}});
  await pending;
  assert.equal(notices.length,count);
  assert.equal(box.closed,1);
});
test('shared library: failed delete is not a success', async () => {
  const {box,store,notices}=view();
  await box._loadKnowledgeDocs();
  store.deleteDoc=async()=>({ok:false});
  box.deleteKnowledgeDoc(doc_uuid);
  await box.pending;
  assert.equal(notices.at(-1).kind,'error');
});
