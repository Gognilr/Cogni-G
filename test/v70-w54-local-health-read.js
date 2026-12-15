'use strict';
// Q169: replace both transports; never open a socket, launch a model, or use a credential.
const assert = require('node:assert/strict'), fs = require('node:fs'), ts = require('typescript');
const {EventEmitter} = require('node:events'), vm = require('node:vm');
const file = 'src/services/local-model-health-service.ts';
const result = ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,reportDiagnostics:true,
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true}});
assert.deepEqual(result.diagnostics, []);
const page = fs.readFileSync('src/renderer/pages/page-model-config.js','utf8');
const i = page.indexOf('window.pingLocalProvider = async function'), j=page.indexOf('window.fillModelName =',i);
assert(i>=0 && j>i);
const A='http://127.0.0.1:11434', B='https://localhost:8201/v1';
function setup() {
  const requests=[];
  const transport={get(url,opts,callback){
    assert.equal(opts.timeout,5000);
    const req = new EventEmitter();req.destroy=()=>{};
    requests.push({url,timeout:()=>req.emit('timeout'),respond(status,body,mode){
      const res=new EventEmitter();res.statusCode=status;res.complete=mode!=='short';
      res.destroy=()=>{res.destroyed=true;};callback(res);
      if (res.destroyed) return;
      if (mode==='abort') res.emit('aborted');
      res.emit('data',Buffer.from(body));res.emit('end');
    }});
    return req;
  }};
  const out={},imports={http:transport,https:transport,url:{URL}};
  new Function('require','exports',result.outputText)(k=>{assert(Object.hasOwn(imports,k));return imports[k];},out);
  return {service:out.localModelHealthService,requests};
}
async function show(data) {
  const btn={},label={};
  const ctx={document:{getElementById:id=>id==='mpHealthBtn'?btn:label},t:String,
    api:{local:{ping:()=>({ok:true,data})}},_mcStartProbe:()=>({current:()=>true,provider:{provider_type:'local',endpoint_url:A}})};
  ctx.window=ctx;vm.runInNewContext(page.slice(i,j),ctx);await ctx.pingLocalProvider('p');assert.equal(btn.disabled,false);
  return label.textContent;
}
(async()=>{
  let failed=0,total=0;
  async function check(name,test){++total;try{await test(setup());}catch(e){failed++;console.error('FAIL',name,e.message.slice(0,110));}}
  const valid='{"models":[{"name":"sample","size":0}]}', empty='{"data":[]}';
  for (const [status,body,mode] of [[500,valid],[302,valid],[403,empty],[206,valid],[undefined,valid],
    [200,valid,'short'],[200,valid,'abort'],[200,'not json'],[200,'{"error":"not a list","data":[]}'],
    [200,'{}'],[200,'{"data":[{}]}'],[200,'{"models":[],"data":[]}']]) {
    await check('rejected '+status+' '+mode, async({service,requests})=>{
      const pending=service.ping('p',A); requests[0].respond(status,body,mode);
      const r=await pending;assert.equal(r.reachable,false);assert.equal(r.loaded_models.length,0);
      const label=await show(r);assert(!label.includes('sample'));assert(!label.includes('已读取'));
      if(status===500)assert.match(label,/HTTP 500/);
      if(status===200&&!mode)assert.match(label,/有效模型清单/);
    });
  }
  await check('listing is not inference; cache same URL only',async({service,requests})=>{
    const pending=service.ping('p',A);assert.equal(requests[0].url,A+'/api/tags');
    requests[0].respond(200,valid);
    const r=await pending;assert.equal(r.loaded_models[0].size_gb,0);assert(r.listing_verified);
    const label=await show(r);assert(label.includes('sample'));assert(label.includes('未测试推理'));assert(!label.includes('已加载'));
    assert.equal(await service.ping('p',A),r);assert.equal(requests.length,1);
    const newer=service.ping('p',B);assert.equal(requests.length,2);assert.equal(requests[1].url,B+'/models');
    requests[1].respond(200,'{"data":[{"id":"different"}]}');assert.equal((await newer).loaded_models[0].model_name,'different');
  });
  await check('empty is distinct from unavailable and old bridge',async({service,requests})=>{
    const pending=service.ping('p',A);requests[0].respond(200,empty);const r=await pending;
    assert((await show(r)).includes('清单为空'));
    assert((await show({...r,listing_verified:undefined})).includes('未核验 HTTP'));
  });
  await check('latest response owns cache',async({service,requests})=>{
    const first=service.ping('p',A), second=service.ping('p',B);
    requests[1].respond(200,empty);const newer=await second;
    requests[0].respond(200,valid);await first;
    const reused=service.ping('p',B);assert.equal(requests.length,2);assert.equal(await reused,newer);
  });
  await check('clear during request; timeout retry',async({service,requests})=>{
    const a=service.ping('p',A);service.clearCache('p');requests[0].respond(200,valid);await a;
    const b=service.ping('p',A);assert.equal(requests.length,2);requests[1].timeout();
    assert.equal((await b).reachable,false);
    const c=service.ping('p',A);assert.equal(requests.length,3);requests[2].respond(200,empty);
    assert.equal((await c).listing_verified,true);
  });
  console.log('Q169 READ MODEL LIST',total-failed,'/',total);if(failed)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1;});
