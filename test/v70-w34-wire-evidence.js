'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {bindBalancePreview, balancePreviewForWire}=require('../dist/services/outbound/balance-preview-evidence');
const {buildProviderRequestBody}=require('../dist/services/outbound/provider-protocol');
const {projectMaterialBalanceEvidence}=require('../dist/services/outbound/context-projection');
const alias='F_123456789ABCDEF00123', other='DO_NOT_EXPORT';
const canonical=projectMaterialBalanceEvidence({contract:'graph_balance_result.v1',conclusion:'INSTRUMENT_SUSPECT',
  precision_basis:'DEFAULT_ADVISORY',suspect_fields:['ft-1',other],imbalance_ratio_pct:2.345,flow:12420.9221,
  suspect_nodes:['SECRET_LOCAL_UNIT']},code=>code==='ft-1'?{}:null,code=>alias);
const context=JSON.stringify({material_balance_evidence:canonical}),prompt='complete trusted composed message\n'+context;
test('canonical strict egress / wire proof under OpenAI, Anthropic and isolated CDP',()=>{
  assert.deepEqual(canonical,{conclusion:'INSTRUMENT_SUSPECT',precision_basis:'DEFAULT_ADVISORY',suspect_points:[alias],imbalance_ratio_pct:2.35});
  const proof=bindBalancePreview(context,prompt,s=>s),messages=[{role:'system',content:'policy'},{role:'user',content:prompt}];
  for(const vendor of ['openai','anthropic']){
    const body=buildProviderRequestBody({endpoint_url:'http://localhost',vendor},{messages,model:'fixture',maxTokens:100});
    assert.deepEqual(balancePreviewForWire(proof,body,'direct',true),canonical);
    assert.equal(balancePreviewForWire(proof,body,'direct',false),undefined);
  }
  assert.deepEqual(balancePreviewForWire(proof,JSON.stringify({request:{messages}}),'cdp',true),canonical);
});
test('never treat marker text/assistant/tool as evidence; changed content or budget drops are silent',()=>{
  const evidence=bindBalancePreview(context,prompt,s=>s);
  const msg=(role,content)=>JSON.stringify({messages:[{role,content}]});
  assert.equal(bindBalancePreview('{}',prompt,s=>s),undefined);
  assert.equal(bindBalancePreview(context,prompt,s=>s.replace('DEFAULT_ADVISORY','unknown')),undefined);
  for(const [role,text] of [['tool',prompt],['assistant',prompt],['system',prompt],['user','arbitrary\n'+prompt],['user',prompt.replace('2.35','2.4')]])
    assert.equal(balancePreviewForWire(evidence,msg(role,text),'direct',true),undefined);
  const final=JSON.stringify({material_balance_evidence:{conclusion:'PASSED',precision_basis:'DECLARED',imbalance_ratio_pct:0}});
  const proof=bindBalancePreview(final,final,s=>s);
  assert.deepEqual(balancePreviewForWire(proof,msg('user',final),'direct',true),
    {conclusion:'PASSED',precision_basis:'DECLARED',suspect_points:[],imbalance_ratio_pct:0});
  assert.equal(bindBalancePreview(context.replace('2.35','101'),prompt,s=>s),undefined);
});
