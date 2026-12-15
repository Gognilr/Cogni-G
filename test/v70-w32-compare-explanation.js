'use strict';
// T03/T04, transient synthetic input only. The browser cannot contact a service or a picker.
const assert=require('node:assert/strict'),fs=require('node:fs'),{chromium}=require('playwright');
const {compareWorkbook}=require('../dist/services/workbook-review-comparison');
const source=fs.readFileSync('src/renderer/pages/data-gateway/workbook-review.js','utf8');
function make(variant) {
  const rows=[['期','批次','规格','收率','质量甲','质量乙']];
  const append=(period,g,n,v)=>{for(let i=0;i<n;i++)rows.push([period,'ID'+rows.length,g,v,100*v,100]);};
  append('前','甲',8,0.96);append('前','乙',2,0.86);
  append('后','甲',2,variant==='same'?0.99:0.97);
  append('后','乙',8,variant==='mixed'?0.84:variant==='same'?0.98:0.87);
  if(variant==='absent')rows.splice(-8);
  if(variant==='missing')rows[2][3]=null;
  if(variant==='zeroDenominator')rows[1][5]=0;
  if(variant==='tailBasis'){rows[10][4]=null;rows[20][5]=0;}
  const rowNumbers=rows.map((_,i)=>i<11?i+1:i+2);
  return {name:'合成',rows,rowNumbers,review:{firstColumn:0,
    percentCells:rowNumbers.slice(1).map(n=>'D'+n)}};
}
const spec={period:0,batch:1,group:2,metric:3,before:'前',after:'后',unit:'percent',sameDefinition:true,
  sameCoverage:true,numerator:4,denominator:5,sameBasis:true};
let count=0,failed=0;
function check(name,ok) {count++;if(!ok){failed++;console.error('FAIL',name);}}
(async()=>{
  const r=compareWorkbook({sheet:make('missing')},spec);
  check('total not equal to valid metric count',r.beforeRows===10&&r.beforeN===9&&r.totalBeforeN===10);
  check('source totals',r.totalBeforeBasis?.numeratorSum===940&&r.totalBeforeBasis?.denominatorSum===1000);
  const bad=compareWorkbook({sheet:make('zeroDenominator')},spec);
  check('one invalid basis',bad.totalBeforeBasis===null&&bad.totalAfterBasis?.denominatorSum===1000);
  const no=compareWorkbook({sheet:make('base')},{...spec,sameBasis:false});
  check('basis not asserted',no.totalBeforeBasis===null&&no.totalAfterBasis===null);
  check('no cell advice on unconfirmed basis',no.ratioIssues?.length===0);
  check('wrong denominator is located',bad.ratioIssues?.[0]?.row===2&&bad.ratioIssues[0].column===5);
  for(const [num,den,pct,reason] of [[0,1,'E2','FORMAT'],[null,0,null,'MISSING'],[1,'100',null,'NUMBER'],[2,-1,null,'POSITIVE']]){
    const sheet=make('base');
    sheet.rows[1][4]=num;sheet.rows[1][5]=den;sheet.rows[2][5]=0;
    if(pct)sheet.review.percentCells.push(pct);
    const out=compareWorkbook({sheet},spec);
    check('first issue only '+reason,out.ratioIssues?.length===1&&out.ratioIssues[0].reason===reason&&
      out.ratioIssues[0].row===2&&out.totalBefore===null&&out.before===94&&out.totalAfter===89);
  }
  const over=make('zeroDenominator');over.rows[2][4]=over.rows[3][4]=Number.MAX_VALUE;
  assert.throws(()=>compareWorkbook({sheet:over},spec),e=>e.errorCode==='REVIEW_NUMBER_RANGE');
  const normal=make('base');normal.rows[1][4]=0;
  const genuineZero=compareWorkbook({sheet:normal},spec);
  check('zero numerator still legal',genuineZero.ratioIssues?.length===0&&genuineZero.totalBefore!==null);
  const absent=make('base');absent.rows=absent.rows.slice(0,11);absent.rowNumbers=absent.rowNumbers.slice(0,11);
  assert.throws(()=>compareWorkbook({sheet:absent},spec),/所选两期/);
  const browser=await chromium.launch(process.platform==='win32'?{channel:'msedge'}:{});
  try{
    const page=await browser.newPage({offline:true,locale:'zh-CN'});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.setContent('<html lang="zh-CN"><main id="page-data-gateway" class="active"><section id="root"></section></main></html>');
    await page.exposeFunction('calc',(sheet,spec)=>compareWorkbook({sheet},spec));
    await page.evaluate(()=>{
      window.t=s=>s;
      window.api={historian:{workbookReview:async req=>{
        switch(req.op){
          case 'verify':if(window.revoked)return {ok:false,errorCode:'REVIEW_DENIED'};return {ok:true,data:{allowed:true}};
          case 'status':return {ok:true,data:{allowed:true}};
          case 'open':return {ok:true,data:{id:window.which,sheet:window.fixture}};
          case 'close':return {ok:true};
          case 'compare':return {ok:true,data:await window.calc(window.fixture,req.spec)};
          default:throw Error('unexpected IPC');
        }
      }}};
    });
    await page.addScriptTag({content:source});
    await page.evaluate(()=>window.GwWorkbookReview.render(document.querySelector('#root')));
    const field=k=>page.locator('#gw-workbook-'+k);
    for(const variant of ['base','same','mixed','absent','missing','zeroDenominator','tailBasis']){
      await page.evaluate(([which,sheet])=>{window.which=which;window.fixture=sheet;},[variant,make(variant)]);
      await field('open').click();await field('definition').check();await field('coverage').check();
      if(['missing','zeroDenominator','tailBasis'].includes(variant)){
        await page.locator('form summary').click();await field('numerator').selectOption('4');
        await field('denominator').selectOption('5');await field('basis').check();
      }
      await field('compare').click();await field('trace').waitFor();
      const body=await field('result').textContent();
      if(variant==='base'){
        check('headline',body.startsWith('实际差异：94% → 89%本期减基期：-5 个百分点'));
        check('counterfactual',body.includes('对照值）：95%')&&body.includes('变化方向相反')&&body.includes('样本很少'));
        check('no denominator guessing',!body.includes('分母合计')&&body.includes('不计算综合比率'));
        check('method',body.includes('合成 · v1')&&body.includes('该组基期有效数量占比'));
      }
      if(variant==='same')check('same',body.includes('变化方向相同')&&!body.includes('变化方向相反'));
      if(variant==='mixed')check('mixed',body.includes('变化方向不一致'));
      if(variant==='absent')check('no common coverage',!body.includes('变化方向')&&body.includes('对照值）：不计算'));
      if(variant==='missing')check('source sums',body.includes('分子合计 · E · 质量甲940890')&&body.includes('分母合计 · F · 质量乙1,0001,000'));
      if(variant==='tailBasis'){
        const locate=page.locator('[data-workbook-ratio-issue]');
        const labels=await locate.allTextContents();
        check('two skipped physical rows in independent periods',labels.length===2&&labels[0].includes('E11')&&labels[1].includes('F22')&&
          labels[0].includes('空白')&&labels[1].includes('分母必须大于零'));
        if(labels.length===2){
          await locate.nth(1).click();
          const trace=await field('trace').textContent();
          check('jump to the physical row without paging',trace.includes('原行 · 合成 · 22')&&trace.includes('F22质量乙0'));
          await page.evaluate(()=>{window.revoked=true;});
          await locate.nth(0).click();
          check('revocation clears before inspection',(await field('trace').count())===0&&
            !(await page.locator('#root').textContent()).includes('F22'));
        }
      }
      if(variant==='zeroDenominator')check('not computable basis',body.includes('分母合计 · F · 质量乙不计算1,000'));
    }
    check('no page errors',errors.length===0);
    console.log('T03/T04 METHOD',browser.version(),count-failed,'/',count);if(failed)process.exitCode=1;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
