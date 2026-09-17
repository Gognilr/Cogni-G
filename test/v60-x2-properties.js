'use strict';
const assert=require('assert'),crypto=require('crypto'),fs=require('fs'),path=require('path'),cp=require('child_process');
const root=path.resolve(__dirname,'..'),fc=require('fast-check'),q=require(path.join(root,'dist/services/industrial-quantity'));
fc.assert(fc.property(fc.double({min:-1e7,max:1e7,noNaN:true,noDefaultInfinity:true}),fc.double({min:-1e7,max:1e7,noNaN:true,noDefaultInfinity:true}),(a,b)=>{const x=q.makeQuantity(a,'kg',q.dimensionKey({m:1})),y=q.makeQuantity(b,'kg',q.dimensionKey({m:1}));assert(Math.abs(q.sub(q.add(x,y),y).value-a)<=Math.max(1e-7,Math.abs(a)*1e-12));}),{numRuns:300});
fc.assert(fc.property(fc.double({min:-1e6,max:1e6,noNaN:true,noDefaultInfinity:true}),v=>{const t=q.temperature(v),d=q.deltaT(v/3);assert.strictEqual(q.sub(q.add(t,d),t).dim,q.DIM_TEMPERATURE_DELTA);}),{numRuns:200});
const py=path.join(root,'ml','.venv','Scripts','python.exe');assert(fs.existsSync(py),'X2 需要项目已有 ml/.venv Python');
const s=`import sys,numpy as np\nsys.path.insert(0,'ml')\nfrom engines.reconciliation import reconcile\nfrom sklearn.preprocessing import StandardScaler\nr={'constraints':[[1,1]],'c':[0],'y':[10,-8],'sigma':[1,2],'measured_mask':[True,True],'labels':['a','b']};a=reconcile(r);k=17;b=reconcile({'constraints':[[1,1]],'c':[0],'y':[10*k,-8*k],'sigma':[k,2*k],'measured_mask':[True,True],'labels':['a','b']});assert np.allclose(np.array(b['x_hat'])/k,a['x_hat']) and abs(b['chi2']['obs']-a['chi2']['obs'])<1e-9\nX=np.array([[1.,2.],[3.,4.],[5.,6.]]);assert np.allclose(StandardScaler().fit(X).transform(X),StandardScaler().fit(X*1000).transform(X*1000));print('X2 python metamorphic passed')`;
const r=cp.spawnSync(py,['-c',s],{cwd:root,encoding:'utf8'});assert.strictEqual(r.status,0,r.stderr);assert.match(r.stdout,/passed/);
// ── 训练环境指纹（X2 / V6.7 J32）────────────────────────────────────────────
// 装机态实测：现场机只有冻结好的 ml_server.exe，没有 Python 源码树，
// 原实现只认 ml/requirements.txt ⇒ 每次模型注册都死在「训练环境指纹不可用」，
// M5/M6 在真实客户环境 100% 不可达。修法是按运行形态取真正代表训练环境的东西。
const fpMod=require(path.join(root,'dist/services/training-environment-fingerprint'));
const expected=crypto.createHash('sha256').update(fs.readFileSync(path.join(root,'ml','requirements.txt'))).digest('hex');
const fp=fpMod.trainingEnvironmentFingerprint(root);
assert.strictEqual(fp.requirements_sha256,expected);
assert.strictEqual(fp.requirements_path,'ml/requirements.txt');
assert.strictEqual(fp.source,'requirements','开发态指纹必须声明自己取自依赖清单——两种口径不声明就无法比较');
{
  // 打包态：没有 requirements.txt，但有随包冻结侧车 ⇒ 必须取侧车 sha256，且口径声明为 frozen_sidecar。
  const os=require('os');
  const stage=fs.mkdtempSync(path.join(os.tmpdir(),'x2-fp-'));
  const exeName=process.platform==='win32'?'ml_server.exe':'ml_server';
  const sidecarDir=path.join(stage,'cognig-ml-release','ml_server');
  fs.mkdirSync(sidecarDir,{recursive:true});
  const sidecar=path.join(sidecarDir,exeName);
  fs.writeFileSync(sidecar,'FROZEN-SIDECAR-BYTES');
  const emptyRoot=fs.mkdtempSync(path.join(os.tmpdir(),'x2-noreq-'));
  const origResources=process.resourcesPath;
  try{
    Object.defineProperty(process,'resourcesPath',{value:stage,configurable:true});
    let packaged=null,packagedErr=null;
    try{packaged=fpMod.trainingEnvironmentFingerprint(emptyRoot);}catch(e){packagedErr=e;}
    assert.ok(!packagedErr,'打包态有随包冻结侧车时不得抛「指纹不可用」——现场机没有 Python 源码树，只认 requirements.txt 会让模型注册 100% 不可达：'+(packagedErr&&packagedErr.message));
    assert.strictEqual(packaged.source,'frozen_sidecar','打包态必须取冻结侧车作为训练环境证据');
    assert.strictEqual(packaged.requirements_sha256,crypto.createHash('sha256').update(fs.readFileSync(sidecar)).digest('hex'),
      '打包态指纹必须是那个真的执行训练的二进制的 sha256');
    assert.ok(!path.isAbsolute(packaged.requirements_path),'指纹里记相对布局，绝对路径随安装目录变、进不了可复算证据');
    // 两者都没有 ⇒ 仍须 fail-closed，绝不编造指纹。
    fs.rmSync(sidecar);
    assert.throws(()=>fpMod.trainingEnvironmentFingerprint(emptyRoot),/训练环境指纹不可用/,
      '依赖清单与冻结侧车都取不到时必须抛，不得放行一个空指纹让模型带着假证据上线');
  } finally {
    if(origResources===undefined){delete process.resourcesPath;}
    else{Object.defineProperty(process,'resourcesPath',{value:origResources,configurable:true});}
    try{fs.rmSync(stage,{recursive:true,force:true});fs.rmSync(emptyRoot,{recursive:true,force:true});}catch(_){}
  }
}
console.log('V6.0 X2 property and metamorphic regression passed');
