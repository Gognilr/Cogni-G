'use strict';
// Source for the final, unified synthetic suite only. Abstract symbol equations;
// no live measurements, model, IPC, database, recommendations or network.
const assert=require('node:assert/strict');
const { balanceFormula,bindExistingBalance }=require('../dist/services/background-evidence/bound-balance');
const { evaluateExprAst }=require('../dist/services/expression-ast');
const { withConstraintSetHash }=require('../dist/shared/contracts/constraint-set');

const row=[{code:'a',sign:1},{code:'b',sign:1},{code:'c',sign:-1}];
const second=[{code:'c',sign:1},{code:'d',sign:-1}];
const x={a:1,b:2,c:3,d:3};
const plan=balanceFormula([row,second],x,['a','b'],true);
assert.deepEqual(plan.fields,['a','b','c','d']);
assert.deepEqual(plan.physical,[{features:['a','b'],total:3,tolerance:0}]);
assert.equal(evaluateExprAst(plan.ast,x),true);
assert.equal(evaluateExprAst(plan.ast,{...x,a:0}),false);
assert.equal(evaluateExprAst(plan.ast,{...x,b:1,a:2}),true);
assert.equal(evaluateExprAst(plan.ast,{...x,d:4}),false);
assert.equal(evaluateExprAst(plan.ast,{...x,a:1+1e-11}),false);
assert.equal(balanceFormula([row],x,['a','c'],true),null);
assert.equal(balanceFormula([row],{...x,c:4},['a'],true),null);
assert.equal(balanceFormula([row],{...x,b:NaN},['a'],true),null);
assert.equal(balanceFormula([row],{a:1,b:2},['a'],true),null);
assert.equal(balanceFormula([],x,[],true),null);
assert.equal(balanceFormula([[row[0],row[1]]],x,[],true),null);
assert.equal(balanceFormula([[...row,row[0]]],x,[],true),null);
assert.equal(balanceFormula([[...row,{code:'d',sign:0}]],x,[],true),null);
const base={task_id:7,process_code:'P',status:'READY',failure_codes:[],constraints:[]};
const wrap=constraints=>withConstraintSetHash({...base,constraints});
const c={kind:'MASS_BALANCE',status:'READY',hard:true,operator:'expression',scope:{process_code:'P'},
  source:{source_type:'reconciliation_models'},expression:{contract_version:2,source:'MANUAL'}};
const units=new Map();
assert.equal(bindExistingBalance(wrap([c]),7,x,units),null);
assert.equal(bindExistingBalance(wrap([c,c]),7,x,units),null);
assert.equal(bindExistingBalance(wrap([{...c,kind:'ENERGY_BALANCE'}]),7,x,units),null);
assert.equal(bindExistingBalance(wrap([]),9,x,units),null);
assert.equal(bindExistingBalance({...wrap([]),status:'BLOCKED'},7,x,units),null);
assert.equal(bindExistingBalance({...wrap([]),process_code:'OTHER'},7,x,units),null);
const untouched=wrap([]);
assert.equal(bindExistingBalance(untouched,7,x,units).set,untouched);

const { projectOutboundEnrichmentBlocks }=require('../dist/services/outbound/context-projection');
const wire={ml_reverse_range:{contract:'background_analysis.v1',kind:'reverse_range',task:1,process:'P',
  model:{approval:'a'.repeat(64),run:'R'},input:'b'.repeat(64),
  rows:[{field:'a',low:1,high:1},{field:'b',low:2,high:2}]}};
projectOutboundEnrichmentBlocks(wire,c=>c==='a'?{strategy:'P2_AFFINE',map:x=>x+7}:null,
  code=>code==='a'?'F_'+'A'.repeat(20):null);
assert.deepEqual(wire,{});
