const fs=require('fs'),path=require('path'),crypto=require('crypto'),assert=require('assert');
const root='E:/GitHub/Cogni-G';
const base=require(root+'/scripts/electron-builder-fieldtest.cjs');
const prior='C:/Users/Administrator/AppData/Local/Programs/CogniG/resources/seed-db/chemical-decision.db';
const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const expected='ad4a7b56f946eaad36accdee368c51a1b99985134cc6432c4b44b70772fdf1ba';
assert.strictEqual(hash(prior),expected);
const priorTime=new Date(JSON.parse(fs.readFileSync('C:/Users/Administrator/AppData/Roaming/工智策/.seed-db-origin.json','utf8')).mainMtimeMs);
assert(!base.afterPack,'Existing hook must not be overwritten');
module.exports={...base,nsis:{...base.nsis,include:'E:/CogniG-scratch/def6-20261011/installer-corpus-identity.nsh'},afterPack:async context=>{
  const file=path.resolve(context.appOutDir,'resources/seed-db/chemical-decision.db');
  assert(file.startsWith(path.resolve(root,'release')+path.sep),'Packaged seed target outside release');
  assert.strictEqual(hash(file),expected,'Only byte-identical corpus may retain prior corpus identity');
  fs.utimesSync(file,priorTime,priorTime);
  fs.writeFileSync(root+'/docs/V6.8/取证/运行产物/DEF6-20261011/seed-identity-preserved.json',JSON.stringify({seed_sha256:expected,main_mtime_ms:Math.floor(fs.statSync(file).mtimeMs),same_corpus_bytes:true,user_origin_file_modified:false,user_database_modified:false,reason:'Repack the same validated T5 corpus without triggering corpus replacement'},null,2));
}};
