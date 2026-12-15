'use strict';
// T06: actual registration body and request schemas, synthetic trusted reader, clock, session and IPC transport.
const fs=require('node:fs'), assert=require('node:assert/strict'),ts=require('typescript');
const {chromium}=require('playwright'), {z}=require('zod'),{randomUUID}=require('node:crypto');
const {contentSha256}=require('../dist/shared/contracts/canonical-hash');
const text=fs.readFileSync('src/main/ipc/historian.ts','utf8');
const a=text.indexOf('const reviewColumn ='),b=text.indexOf('function isReviewLocalPath(',a),c=text.indexOf('function reviewFailure(',b);
assert(a>=0&&a<b&&b<c);
const code=ts.transpileModule(text.slice(a,b)+text.slice(c),{fileName:'review-handler.ts',reportDiagnostics:true,
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}});
assert.deepEqual(code.diagnostics,[]);
const source=fs.readFileSync('src/renderer/pages/data-gateway/workbook-review.js','utf8');
const sample={sha256:'a'.repeat(64),sheet:{name:'A',rows:[['期','收率'],['前',0.92],['后',0.94]],
  rowNumbers:[1,2,3],review:{firstColumn:0,percentCells:['B2','B3']}}};
const newer={sha256:'b'.repeat(64),sheet:{name:'B',rows:[['收率','期'],[0.82,'前'],[0.84,'后']],
  rowNumbers:[1,2,3],review:{firstColumn:0,percentCells:['A2','A3']}}};
function fixture() {
  const handlers={},state={session:{},grantId:1,allow:true,opened:sample,now:1000,reads:0,compares:0};
  class WorkbookReviewError extends Error {constructor(code,msg){super(msg);this.errorCode=code;}}
  class WorkbookReviewReader {
    assertReady(){}
    cancel(){}
    async open(auth){state.reads++;assert(auth.authorize());return await state.opened;}
  }
  const access={permit(){
    if(!state.allow)throw new WorkbookReviewError('REVIEW_DENIED','denied');
    return {session:state.session,grantId:state.grantId};
  }};
  const api={exports:{},z,WorkbookReviewError,WorkbookReviewReader,randomUUID,contentSha256,
    getSessionEndSignal:()=>new AbortController().signal, referentialIntegrityService:{getRepairModeEntrySignal:()=>new AbortController().signal},
    Date:{now:()=>state.now},setTimeout:()=>({unref(){}}),clearTimeout(){},
    ipcMain:{handle:(name,fn)=>{handlers[name]=fn;}},
    ipcOk:data=>({ok:true,data}),ipcErr:errorCode=>({ok:false,errorCode}),
    parseIpcInput:(schema,value)=>({ok:true,data:schema.parse(value)}),
    compareWorkbook:(_input,spec)=>{
      state.compares++;
      return {before:92,after:94,beforeN:1,afterN:1,delta:2,warnings:[],excluded:[],sources:[],groups:[],
        totalBefore:null,totalAfter:null,beforeRows:1,afterRows:1,methodVersion:1};
    }};
  new Function(...Object.keys(api),code.outputText)(...Object.values(api));
  api.exports.registerWorkbookReviewHandlers({},access,()=>{throw Error('picker forbidden');},()=>{throw Error('picker forbidden');});
  return {state,call:req=>handlers['historian:workbookReview']({},req)};
}
let n=0,failed=0;
function check(label,test){++n;if(!test){failed++;console.error('FAIL',label);}}
(async()=>{
  for(const mode of ['same','session','grant','new','sheet','late','closed','cross-expiry','cancelled','denied']){
    const {state,call}=fixture(),open=()=>call({op:'open'});
    const first=await open();assert(first.ok&&first.data.sameInput!==true);
    if(mode==='session')state.session={};
    if(mode==='grant')state.grantId++;
    if(mode==='new')state.opened=newer;
    if(mode==='sheet')state.opened={...sample,sheet:{...sample.sheet,name:'second'}};
    if(mode==='late')state.now+=900000;
    if(mode==='closed')await call({op:'close'});
    if(mode==='denied'){state.allow=false;assert(!(await open()).ok);assert.equal(state.reads,1);state.allow=true;}
    let finish;
    if(mode==='cross-expiry'||mode==='cancelled'){
      state.opened=new Promise(resolve=>{finish=resolve;});const pending=open();
      if(mode==='cross-expiry')state.now+=900000;
      else await call({op:'close'});
      finish(sample);const response=await pending;
      if(mode==='cancelled'){check(mode,!response.ok);continue;}
      check(mode,response.ok&&response.data.sameInput!==true);continue;
    }
    const second=await open();
    check(mode,second.ok && second.data.id!==first.data.id &&
      (second.data.sameInput===true)===(mode==='same') && !(await call({op:'verify',id:first.data.id})).ok);
    assert(!('previous' in second.data));assert.equal(state.compares,0);
  }
  // Distinguish identical bytes from workbook changes outside the selected detail.
  for(const mode of ['equivalent','cell','position','offset','unit','rename','session','grant','expiry','closed','denied','late']){
    const {state,call}=fixture(),open=()=>call({op:'open'});
    const initial=await open();assert.equal(initial.data.sameReviewData===true,false);
    state.opened=structuredClone(sample);state.opened.sha256='e'.repeat(64);
    const data=state.opened.sheet;
    if(mode==='cell')data.rows[2][1]=0;
    if(mode==='position')data.rowNumbers[2]=4;
    if(mode==='offset')data.review.firstColumn=1;
    if(mode==='unit')data.review.percentCells.pop();
    if(mode==='rename')data.name='B';
    if(mode==='session')state.session={};
    if(mode==='grant')state.grantId++;
    if(mode==='expiry')state.now+=900000;
    if(mode==='closed')await call({op:'close'});
    if(mode==='denied'){state.allow=false;assert(!(await open()).ok);state.allow=true;}
    let result;
    if(mode==='late'){
      let finish;const value=state.opened;state.opened=new Promise(resolve=>{finish=resolve;});
      const pending=open();state.now+=900000;finish(value);result=await pending;
    } else result=await open();
    assert.equal(result.ok,true);
    assert.equal(result.data.sameInput,false);
    check('equivalent selected rows '+mode,(result.data.sameReviewData===true)===(mode==='equivalent'));
    assert(!('reviewDigest' in result.data)&&!('previous' in result.data)&&!('spec' in result.data));
  }
  // No method, identities or authorization are returned. Only current positions can cross the live replacement.
  const custom={sha256:'c'.repeat(64),sheet:{name:'lab',rows:[['周期名','检验率','类别','单号','净重','投入'],['2026-01',.9,'A','x',90,100],['2026-02',.8,'B','y',80,100]],
    rowNumbers:[1,2,3],review:{firstColumn:0,percentCells:['B2','B3']}}};
  const swapped={sha256:'d'.repeat(64),sheet:{name:'lab',rows:[['说明','投入','检验率','周期名','单号','净重','类别','收率'],['-',100,.8,'2026-02','y',80,'B',0],['-',100,.9,'2026-01','x',90,'A',0]],
    rowNumbers:[1,2,3],review:{firstColumn:0,percentCells:['C2','C3']}}};
  const spec={period:0,metric:1,group:2,batch:3,numerator:4,denominator:5,unit:'percent',before:'2026-01',after:'2026-02',sameDefinition:true,sameCoverage:true,sameBasis:true};
  for(const mode of ['match','never-compared','different-sheet','old-duplicate','new-duplicate','denominator','session','grant','expired','closed','denied','cross-expiry','cancelled']) {
    const fx=fixture(), f=fx.state, open=()=>fx.call({op:'open'});
    f.opened=structuredClone(custom);
    if(mode==='old-duplicate')f.opened.sheet.rows[0].push(' 检验率 ');
    const start=await open();
    if(mode!=='never-compared') assert((await fx.call({op:'compare',id:start.data.id,spec})).ok);
    f.opened=structuredClone(swapped);
    if(mode==='different-sheet')f.opened.sheet.name='other';
    if(mode==='new-duplicate')f.opened.sheet.rows[0].push(' 检验率 ');
    if(mode==='denominator')f.opened.sheet.rows[0][1]='湿基投入';
    if(mode==='session')f.session={};
    if(mode==='grant')f.grantId++;
    if(mode==='expired')f.now+=900000;
    if(mode==='closed')await fx.call({op:'close'});
    if(mode==='denied'){f.allow=false;assert(!(await open()).ok);f.allow=true;}
    let result;
    if(mode==='cross-expiry'||mode==='cancelled') {
      let finish;f.opened=new Promise(resolve=>{finish=resolve;});const pending=open();
      if(mode==='cross-expiry')f.now+=900000;else await fx.call({op:'close'});
      finish(swapped);result=await pending;
      if(mode==='cancelled'){check('cancelled replacement rejected',!result.ok);continue;}
    }else result=await open();
    const out=result.data;
    if(mode==='match')check('custom reordered without substitute',JSON.stringify(out.columnHints)===JSON.stringify({period:3,metric:2,group:6,batch:4,numerator:5,denominator:1}));
    else if(['old-duplicate','new-duplicate','denominator'].includes(mode))check(mode+' requires selection',out.columnHints===null);
    else check('no column history: '+mode,!Object.hasOwn(out,'columnHints'));
    assert(!Object.hasOwn(out,'spec')&&!Object.hasOwn(out,'previous'));
  }
  const {state,call}=fixture();
  const browser=await chromium.launch(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:process.platform==='win32'?{channel:'msedge'}:{});
  try{
    const page=await browser.newPage({offline:true,locale:'zh-CN'});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.exposeFunction('review',call);
    await page.setContent('<main id="page-data-gateway" class="active"><section id="root"></section></main>');
    await page.evaluate(()=>{window.t=s=>s;window.api={historian:{workbookReview:window.review}};});
    await page.addScriptTag({content:source});
    await page.evaluate(()=>window.GwWorkbookReview.render(document.querySelector('#root')));
    const ctl=k=>page.locator('#gw-workbook-'+k);
    const open=async()=>{await ctl('open').click();await ctl('period-column').waitFor();};
    const compare=async()=>{await ctl('definition').check();await ctl('coverage').check();await ctl('compare').click();await ctl('trace').waitFor();};
    await open();await compare();
    check('first result',state.compares===1&&(await ctl('result').innerText()).includes('94%'));
    await open();
    check('prior answer cleared',!await ctl('definition').isChecked()&&!await ctl('coverage').isChecked()&&
      state.compares===1&&!(await ctl('result').innerText()));
    check('same input warning',await ctl('unchanged').count()===1);
    await compare();check('distinguish same-input calculation',(await ctl('result').innerText()).includes('同表重算'));
    state.opened=structuredClone(sample);state.opened.sha256='e'.repeat(64);await open();
    const message=await ctl('unchanged').count() ? await ctl('unchanged').innerText() : '';
    check('different bytes, matching detail',message.includes('所选明细的核对数据未变')&&!message.includes('文件内容与上次完全相同')&&
      !await ctl('definition').isChecked()&&!await ctl('coverage').isChecked()&&!(await ctl('result').innerText()));
    await compare();check('equivalent data recalculation',(await ctl('result').innerText()).includes('同表重算'));
    state.opened=newer;await open();
    check('reordered roles',await ctl('period-column').inputValue()==='1'&&await ctl('metric-column').inputValue()==='0'&&
      !await ctl('unchanged').count()&&!await ctl('coverage').isChecked()&&!await ctl('definition').isChecked()&&
      !(await ctl('result').innerText()));
    state.grantId++;
    await ctl('definition').check();await ctl('coverage').check();await ctl('compare').click();
    await ctl('period-column').waitFor({state:'detached'});
    check('revoked clears before compare',state.compares===3&&!(await ctl('unchanged').count()));
    state.opened=custom;await ctl('retry').click();await open();
    for(const [id,v] of [['period-column','0'],['metric-column','1'],['group','2'],['batch','3'],['numerator','4'],['denominator','5']]) {
      if(id==='group')await ctl('details-summary').click();
      await ctl(id).selectOption(v);
    }
    await ctl('basis').check();await compare();
    state.opened=swapped;await open();
    const positions=await Promise.all(['period-column','metric-column','group','batch','numerator','denominator'].map(k=>ctl(k).inputValue()));
    check('manual roles follow unique labels',positions.join(',')==='3,2,6,4,5,1'&&await ctl('column-hint').count()===1);
    check('no reused confirmation',!await ctl('definition').isChecked()&&!await ctl('basis').isChecked()&&!await ctl('coverage').isChecked()&&!(await ctl('result').innerText()));
    if(positions.join(',')==='3,2,6,4,5,1'){
      await ctl('details-summary').click();await ctl('basis').check();await compare();
      state.opened=structuredClone(swapped);state.opened.sheet.rows[0][1]='湿基投入';await open();
      check('denominator changed, no guessed fallback',await ctl('metric-column').inputValue()===''&&
        (await ctl('column-hint').innerText()).includes('重新指定')&&!await ctl('coverage').isChecked());
    } else check('denominator test requires matching roles',false);
    assert.deepEqual(errors,[]);
    console.log('T06 SAME SESSION',browser.version(),n-failed,'/',n);if(failed)process.exitCode=1;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
