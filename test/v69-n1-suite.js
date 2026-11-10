'use strict';
// One launcher retains the actual exit code of every focused gate.
const {spawnSync}=require('child_process');
const path=require('path'),fs=require('fs');
const root=path.resolve(__dirname,'..');
const receipt=path.join(root,'docs/V6.9/取证/20261029-T7-T2返工/专项');
fs.mkdirSync(receipt,{recursive:true});
const jobs=[
 ['t1','electron','test/v69-t1-truncation.js'],
 ['t2','electron','test/v69-t2-calling-watchdog.js'],
 ['t3','electron','test/v68-c1-outbound-identity.js'],
 ['t4','electron','test/v69-t4-author.js'],
 ['t5','node','test/v57-w7-offline-gateway-contract.js'],
 ['t7','node','test/p0d-electron-policy.js'],
 ['t7-switches','node','test/v69-t7-switches.js'],
 ['t8','node','CdpGateway/test/outbound-confirmation.test.js'],
 ['t8-ipc','node','CdpGateway/test/outbound-ipc.test.js'],
 ['t9-t10','electron','test/v69-t9-t10-state.js'],
 ['t9-choice','node','test/v68-s1-start-analysis.js'],
 ['t11-t12-t21','electron','test/v69-i2-tag-list.js'],
 ['t12-lims','electron','test/v68-s3-5-lims-three-step.js'],
 ['t13','node','test/v69-t13-adaptive-tail.js'],
 ['t13-regression','electron','test/v68-s3-6-tail-steady-window.js'],
 ['t13-prepared','electron','test/v69-i4-prepared-window.js'],
 ['t14-t17-t20-t23','node','test/v69-t14-t17-t20-t23.js'],
 ['t17-authority','electron','test/v69-t17-restart-authority.js'],
 ['t24-consistency','electron','test/v69-t24-read-consistency.js'],
 ['t22','node','test/v68-s1-onboarding-steps.js'],
 ['t6-t15-t16-t18-t19','node','test/v69-gateway-renderer.js'],
 ['t20-census','node','test/v69-t20-display-census.js'],
 ['t25','node','test/v69-t25-install-checklist.js'],
 ['inline-census','node','scripts/inline-handler-census.js'],
];
let failures=0;
for(const [name,runtime,file] of jobs){
 const result=spawnSync(runtime==='electron'?require('electron'):process.execPath,[...(runtime==='electron'?['--no-sandbox']:[]),file],{cwd:root,encoding:'utf8',env:{...process.env,NODE_ENV:''},maxBuffer:32*1024*1024});
 fs.writeFileSync(path.join(receipt,name+'.log'),(result.stdout||'')+(result.stderr||'')+(result.error?.stack||''));
 fs.writeFileSync(path.join(receipt,name+'.exit'),String(result.status??-1));
 console.log(`${result.status===0?'PASS':'FAIL'} ${name} exit=${result.status}`);
 if(result.status!==0){failures++;console.error((result.stdout||'').slice(-1800)+(result.stderr||'').slice(-1800));}
}
process.exit(failures?1:0);
