'use strict';
// Load the complete real index.ts and invoke its registered IPC handlers.
// Inject only the Electron host and external destination/request boundary.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm'),http=require('http'),ts=require('typescript');
const root=path.resolve(__dirname,'../..');
const {createRequire}=require('module');const gatewayRequire=createRequire(path.join(root,'CdpGateway/dist/main/index.js'));
const {bodySha256}=gatewayRequire('./outbound-confirmation');
async function main(){
  // 本地 Windows 沿用项目暂存盘；托管 CI 无该盘，只用隔离 Runner 临时根。
  const scratchBase=process.env.GITHUB_ACTIONS==='true' && process.env.RUNNER_TEMP
    ? fs.realpathSync(process.env.RUNNER_TEMP)
    : process.platform==='win32' ? require('../../test/helpers/qa-scratch')('E:/CogniG-scratch') : require('node:os').tmpdir();
  const scratch=fs.mkdtempSync(path.join(scratchBase,'v69-t8-ipc-'));
  const received=[],authorizations=[],handlers=new Map();let ready;
  const server=http.createServer((req,res)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{received.push(body);authorizations.push(req.headers.authorization);res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('data: '+JSON.stringify({choices:[{delta:{content:'synthetic reply'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');});});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const sender={id:7,send(){},setWindowOpenHandler(){},on(){}};
  const electron={app:{getPath:()=>scratch,whenReady:()=>({then:fn=>{ready=fn;}}),on(){}},
    BrowserWindow:class {webContents=sender;loadFile(){}setMenuBarVisibility(){}},ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},
    dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[scratch]})},safeStorage:{
      isEncryptionAvailable:()=>true, encryptString:value=>Buffer.from(value), decryptString:value=>value.toString(),
    }};
  const security=gatewayRequire('./security-boundaries');
  function injectedRequire(name){
    if(name==='electron')return electron;
    if(name==='./packaged-debug-guard')return {};
    if(name==='./security-boundaries')return {...security,assertPublicHttpsDestination:async value=>new URL(value)};
    if(name==='https')return {request:(options,callback)=>http.request({...options,hostname:'127.0.0.1',port:server.address().port,lookup:undefined},callback)};
    return gatewayRequire(name);
  }
  const module={exports:{}};
  const source=fs.readFileSync(path.join(root,'CdpGateway/src/main/index.ts'),'utf8');
  const compiled=ts.transpileModule(source+'\nexports.__call=callOpenAICompatible;',{compilerOptions:{module:1,target:9,esModuleInterop:true}}).outputText;
  vm.runInNewContext(compiled,{module,exports:module.exports,require:injectedRequire,__dirname:path.join(root,'CdpGateway/dist/main'),process,Buffer,URL,AbortController,console,setTimeout,clearTimeout},{filename:'gateway-index-ipc.js'});
  ready();
  const event={sender},payload={task:{task_code:'TEST',process_code:'synthetic'},__input_manifest_sha256:'a'.repeat(64),request:{messages:[{role:'user',content:'synthetic content'}]}};
  const models=[{baseUrl:'https://fixture.invalid/chat/completions',apiKey:'synthetic-key',model:'synthetic-A'},{baseUrl:'https://fixture.invalid/chat/completions',apiKey:'synthetic-key',model:'synthetic-B'}];
  const invoke=(channel,...args)=>handlers.get(channel)(event,...args);
  const prepare=models=>{const p=invoke('gateway:prepare',payload,models);assert.equal(p.ok,true,p.error);return p;};
  const approval=p=>({token:p.token,hashes:p.requests.map(r=>r.bodySha256)});
  let failed=0;
  async function check(name,fn){try{await fn();console.log('PASS '+name);}catch(e){failed++;console.error('FAIL '+name+': '+e.stack);}}
  try{
    for(const multi of [false,true]){
      const channel=multi?'gateway:sendMulti':'gateway:send',selected=multi?models:[models[0]],argument=multi?selected:selected[0],tag=multi?'MULTI':'SINGLE';
      await check('T8_IPC_'+tag+'_UNCONFIRMED_ZERO_HTTP',async()=>{const before=received.length,r=await invoke(channel,payload,argument);assert.equal(received.length,before);assert.equal(r.ok,false);});
      await check('T8_IPC_'+tag+'_CONFIRMED_HASH_AND_AUDIT',async()=>{const p=prepare(selected),before=received.length,r=await invoke(channel,payload,argument,approval(p));assert.equal(r.ok,true,JSON.stringify(r));assert.equal(received.length-before,selected.length);const actual=received.slice(before).map(bodySha256).sort();assert.deepEqual(actual,p.requests.map(r=>r.bodySha256).sort());const rows=invoke('audit:list',200);for(const request of p.requests)assert.ok(rows.some(row=>row.event==='confirmed'&&row.request_body_sha256===request.bodySha256&&row.confirmed_at));const again=await invoke(channel,payload,argument,approval(p));assert.equal(again.ok,false);assert.equal(received.length-before,selected.length);});
      await check('T8_IPC_'+tag+'_TAMPER_AND_SENDER_REFUSED',async()=>{const p=prepare(selected),before=received.length;const changed=structuredClone(payload);changed.request.messages[0].content+=' changed';assert.equal((await invoke(channel,changed,argument,approval(p))).ok,false);const q=prepare(selected);assert.equal((await handlers.get(channel)({sender:{...sender,id:8}},payload,argument,approval(q))).ok,false);assert.equal(received.length,before);});
    }
    await check('T8_MISSING_APPROVED_HASH_FAILS_CLOSED',async()=>{const before=received.length;await assert.rejects(()=>module.exports.__call(payload.request.messages,models[0],()=>{}),/确认哈希/);assert.equal(received.length,before);});
    await check('Q218 同名模型批量导出两个 CDPR 且确认与请求分别入账', async () => {
      const sameLabel = models.map(model => ({ ...model, label: 'same label' }));
      const prepared = prepare(sameLabel);
      const sent = await invoke('gateway:sendMulti', payload, sameLabel, approval(prepared));
      assert.equal(sent.successCount, 2);
      const exported = await invoke('cdp:exportMultiResults', sent.results.map(({ modelId, result }) => ({ modelId, result })));
      assert.equal(exported.ok, true);
      assert.equal(new Set(exported.files).size, 2);
      for (const [i, file] of exported.files.entries()) {
        assert.equal(path.extname(file), '.cdpr');
        assert.ok(path.basename(file).includes(sent.results[i].modelId));
        assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), sent.results[i].result);
      }
      const rows = invoke('audit:list', 200).filter(row => row.label === 'same label');
      assert.equal(rows.filter(row => row.event === 'confirmed').length, 2);
      assert.equal(rows.filter(row => row.event === 'request' && row.ok && row.http_status === 200).length, 2);
    });
    await check('T8_CONNECTION_TEST_EXPLICIT_EXCEPTION',async()=>{const before=received.length;const r=await invoke('config:testConnection',models[0]);assert.equal(r.ok,true,r.error);assert.equal(received.length,before+1);});
    await check('W2_GATEWAY_SAVED_CREDENTIAL_STAYS_IN_MAIN',async()=>{
      const saved = invoke('config:saveModels',[models[0]]);
      assert.equal(saved.ok,true,saved.error);
      const masked = invoke('config:getModels')[0];
      assert.equal(masked.apiKeyConfigured,true);
      assert.ok(masked.credentialRef);
      assert.equal(masked.apiKey,undefined);
      assert.equal(invoke('config:getAll').models[0].apiKey,undefined);
      assert.equal(invoke('config:saveModels',[{...masked,label:'synthetic renamed'}]).ok,true);
      const renamed = invoke('config:getModels')[0];
      const reviewed = prepare([renamed]);
      const actual = await invoke('gateway:send',payload,renamed,approval(reviewed));
      assert.equal(actual.ok,true,actual.error);
      assert.equal(authorizations.at(-1),'Bearer synthetic-key');
      const before = received.length;
      const moved = {...renamed,baseUrl:'https://different.invalid/chat/completions'};
      assert.equal(invoke('config:saveModels',[moved]).ok,false);
      assert.equal((await invoke('config:testConnection',moved)).ok,false);
      assert.equal(received.length,before);
    });
  }finally{await new Promise(resolve=>server.close(resolve));}
  // Keep synthetic audit evidence in the task scratch directory for diagnosis.
  console.log('T8 synthetic audit: '+scratch);process.exitCode=failed?1:0;
}
main().catch(e=>{console.error(e);process.exitCode=1;});
