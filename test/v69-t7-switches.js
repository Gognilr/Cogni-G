'use strict';
const fs=require('fs'),path=require('path'),vm=require('vm'),ts=require('typescript'),assert=require('assert');
let failed=0;
for(const app of ['','CdpGateway/']){
  const exports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'..',app+'src/main/packaged-debug-policy.ts'),'utf8'),{compilerOptions:{module:1,target:9}}).outputText,{exports});
  for(const prefix of ['--','-','/']){
    const label='T7_'+(app?'GATEWAY':'MAIN')+'_'+({'--':'DOUBLE','-':'SINGLE','/':'SLASH'}[prefix])+'_PREFIX';
    try{for(const name of ['remote-debugging-port','remote-debugging-pipe','remote-debugging-address','inspect','inspect-brk','inspect-port','debug','debug-brk','js-flags'])for(const form of [name,name+'=9341',name.toUpperCase(),name.toUpperCase()+'=9341'])assert.equal(exports.blockedPackagedDebugArgument(true,[prefix+form],()=>false),prefix+form);console.log('PASS '+label);}catch(e){failed++;console.error('FAIL '+label+': '+e.message);}
  }
}
process.exitCode=failed?1:0;
