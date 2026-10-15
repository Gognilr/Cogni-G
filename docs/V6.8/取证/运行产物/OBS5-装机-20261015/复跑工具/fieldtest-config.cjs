// 本轮（OBS-5 修复）功能包：继承仓库官方功能包配置与全部校验；随包语料与上一包逐字节相同，
// 保留其原文件时间身份，避免已有用户目录把同一份语料误判为「已更新」。
const fs=require('fs'),path=require('path'),crypto=require('crypto'),assert=require('assert');
const root='E:/GitHub/Cogni-G';
const base=require(root+'/scripts/electron-builder-fieldtest.cjs');
const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const expected='ad4a7b56f946eaad36accdee368c51a1b99985134cc6432c4b44b70772fdf1ba';
const priorTime=new Date(JSON.parse(fs.readFileSync('C:/Users/Administrator/AppData/Roaming/工智策/.seed-db-origin.json','utf8')).mainMtimeMs);
assert(!base.afterPack,'Existing hook must not be overwritten');
module.exports={...base,nsis:{...base.nsis,include:'E:/CogniG-scratch/pack-20261015/installer-corpus-identity.nsh'},afterPack:async context=>{
  const file=path.resolve(context.appOutDir,'resources/seed-db/chemical-decision.db');
  assert(file.startsWith(path.resolve(root,'release')+path.sep),'Packaged seed target outside release');
  assert.strictEqual(hash(file),expected,'Only byte-identical corpus may retain prior corpus identity');
  fs.utimesSync(file,priorTime,priorTime);
}};
