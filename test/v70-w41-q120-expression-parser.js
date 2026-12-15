'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const parser=require('../src/renderer/pages/expr-free-text-parser.js');
const opts=[
  {code:'A',name:'压力'}, {code:'B',name:'蒸汽温度'}, {code:'C',name:'CO₂#浓度(%)'},
  {code:'MIXED_CN',name:'且石层压力'}, {code:'A-B',name:'流量差'}, {code:'A]B',name:'括号测点'},
  {code:'D1',name:'流量'}, {code:'D2',name:'流量'}, {code:'__proto__',name:'特殊编码'},
];
const ast=(text, fieldOpts=opts, overrides, mode)=> {
  const value=parser.parseExprFreeText(text,fieldOpts,overrides,mode);
  assert.equal(value.ok,true,value.error);
  return value.ast;
};

test('Q120 full-width operators and numbers, adjacent logic and exponent retain exact meaning',()=>{
  assert.deepEqual(ast('蒸汽温度≥１．２Ｅ－２且压力≠３'),{
    t:'bin',op:'and',l:{t:'bin',op:'>=',l:{t:'field',code:'B'},r:{t:'const',v:0.012}},
    r:{t:'bin',op:'!=',l:{t:'field',code:'A'},r:{t:'const',v:3}},
  });
  assert.equal(ast('且石层压力÷２＜4').l.l.code,'MIXED_CN');
  assert.equal(ast('A＞0或非（B＜１）').r.t,'not');
  assert.equal(ast('A*3.1E+5',opts,undefined,{root:'number'}).r.v,310000);
});

test('Q120 exact bracket syntax permits punctuation and cannot silently shadow arithmetic',()=>{
  assert.equal(ast('[CO₂#浓度(%)] <= 2.5').l.code,'C');
  assert.equal(ast('[A-B] > 0').l.code,'A-B');
  assert.equal(ast('[A]]B] > 0').l.code,'A]B');
  assert.equal(ast('A-B > 0').l.op,'-');
  assert.equal(ast('[__proto__] > 0').l.code,'__proto__');
  assert.equal(ast('sqrt (A) + ln(B) > 2').l.l.name,'sqrt');
  assert.equal(ast('sqrt(A) > 2',opts.concat([{code:'SQRT_FIELD',name:'sqrt'}])).l.name,'sqrt');
});

test('Q120 invalid, out-of-scope and unreviewed ambiguous inputs never become AST',()=>{
  for (const input of ['A >= 1e-', 'A >= 1e999','A > [missing]','[unclosed > 5','A=5','{ "oops": true }','A < 5; exit()',
    'A > constructor(0)', 'A > 1 && 4','A > '+('('.repeat(300))]) {
    assert.equal(parser.parseExprFreeText(input,opts).ok,false,input);
  }
  assert.equal(parser.parseExprFreeText('[CO₂#浓度(%)] > 0',opts.slice(0,2)).stage,'missing');
  assert.equal(parser.parseExprFreeText('流量 > 0',opts,{流量:'C'}).stage,'ambiguous');
  assert.equal(parser.parseExprFreeText('流量 > 0',opts).stage,'ambiguous');
  assert.equal(ast('流量 > 0',opts,{流量:'D2'}).l.code,'D2');
  assert.equal(parser.parseExprFreeText('未知 > 0',opts,{未知:'A'}).stage,'missing');
  assert.equal(parser.parseExprFreeText('A > 0'+' '.repeat(4000),opts).stage,'tokenize');
});
