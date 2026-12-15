'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validateExprAst,evaluateExprAst:run,ExprEvalSkip}=require('../dist/services/expression-ast');
const c=v=>({t:'const',v}),field=code=>({t:'field',code}),b=(op,l,r)=>({t:'bin',op,l,r});
const yes=b('>',c(2),c(1)),no=b('<',c(2),c(1)),div=b('>',b('/',c(1),c(0)),c(1));
test('short circuit inactive operands, never hide evaluated errors',()=>{
  for(const [op,left,result] of [['and',no,false],['or',yes,true]]){
    const x=b(op,left,div);assert.equal(validateExprAst(x).ok,true);assert.equal(run(x,{}),result);
  }
  for(const x of [b('and',yes,div),b('or',no,div)])assert.throws(()=>run(x,{}),ExprEvalSkip);
  const missing=b('>',field('absent'),c(0));assert.throws(()=>run(missing,{}),e=>e.code==='MISSING_VALUE');
  assert.throws(()=>run(missing,{absent:NaN}),e=>e.code==='EVALUATION_ERROR');
});
test('arithmetic overflow is never mapped to a boolean verdict',()=>{
  const max=c(Number.MAX_VALUE), ops=[b('+',max,max),b('-',max,c(-Number.MAX_VALUE)),b('*',max,c(2)),b('/',max,c(0.1))];
  for(const o of ops)assert.throws(()=>run(b('>',o,c(0)),{}),ExprEvalSkip);
});
test('numeric equality: absolute floor near zero, representation noise at scale; inequality is the complement',()=>{
  for(const [x,y,v] of [[0,1e-10,true],[0,1e-9,false],[1e13,1e13+0.002,true],[1e13,1e13+1,false]]){
    assert.equal(run(b('==',c(x),c(y)),{}),v);assert.equal(run(b('!=',c(x),c(y)),{}),!v);
  }
});
