'use strict';
const {spawnSync}=require('child_process'),fs=require('fs'),path=require('path');
const root=path.resolve(__dirname,'..');const folder=path.join(root,'docs/V6.9/取证/20261029-T7-T2返工/回退反例');fs.mkdirSync(folder,{recursive:true});
const cases=[
 ['t1service','electron','test/v69-t1-truncation.js',null,['FAIL T1_AUDIT_PARTIAL_SUCCESS','FAIL T1_DECISION_DOM_PARTIAL_WARNING']],
 ['t2-startup','electron','test/v69-t2-calling-watchdog.js',['--variant=startup'],['FAIL T2_']],
 ['t2-periodic','electron','test/v69-t2-calling-watchdog.js',['--variant=periodic'],['FAIL T2_']],
 ['t2-queue','electron','test/v69-t2-calling-watchdog.js',['--variant=queue'],['FAIL T2_ACTIVE_PROCESSING_AND_WAITING_NOT_RESET','PASS T2_STARTUP_ONE_MINUTE_ORPHAN_RESET','PASS T2_PERIODIC_FAKE_CLOCK_RESET']],
 ['t3goal','electron','test/v68-c1-outbound-identity.js',null,['T3_GOAL_TEXT_RESTORED']],
 ['t3draft','electron','test/v68-c1-outbound-identity.js',null,['T3_EXPERIENCE_DRAFT_ZERO_ALIASES']],
 ['t4','electron','test/v69-t4-author.js',['--restore-author'],['作者']],
 ['t5','node','test/v57-w7-offline-gateway-contract.js',null,['T5_GATEWAY_TRUTHFUL_CONFIDENTIALITY']],
 ['t7','node','test/p0d-electron-policy.js',null,['T7_PACKAGED_DEBUG_REJECTED']],
 ['t7prefix','node','test/v69-t7-switches.js',null,['PASS T7_MAIN_DOUBLE_PREFIX','FAIL T7_MAIN_SINGLE_PREFIX','FAIL T7_MAIN_SLASH_PREFIX','PASS T7_GATEWAY_DOUBLE_PREFIX']],
 ['t7gatewayprefix','node','test/v69-t7-switches.js',null,['PASS T7_GATEWAY_DOUBLE_PREFIX','FAIL T7_GATEWAY_SINGLE_PREFIX','FAIL T7_GATEWAY_SLASH_PREFIX','PASS T7_MAIN_DOUBLE_PREFIX']],
 ['t8send','node','CdpGateway/test/outbound-ipc.test.js',null,['FAIL T8_IPC_SINGLE_UNCONFIRMED_ZERO_HTTP']],
 ['t8multi','node','CdpGateway/test/outbound-ipc.test.js',null,['FAIL T8_IPC_MULTI_UNCONFIRMED_ZERO_HTTP']],
 ['t8hash','node','CdpGateway/test/outbound-ipc.test.js',null,['FAIL T8_MISSING_APPROVED_HASH_FAILS_CLOSED']],
 ['t9','electron','test/v69-t9-t10-state.js',null,['FAIL T9_CANCEL_PREVIEW_READY_WITHOUT_FAILURE_AUDIT']],
 ['t9choice','node','test/v68-s1-start-analysis.js',null,['T9_SINGLE_CLOUD_WITH_OFFLINE_LICENSE_ALWAYS_SHOWS_METHOD_CHOICE']],
 ['t10','electron','test/v69-t9-t10-state.js',null,['FAIL T10_FAILED_TASK_OFFLINE_FINAL_AWAITING']],
 ['t11','electron','test/v69-i2-tag-list.js',null,['T11_SECOND_FILE_ZERO_REQUIRED_CHOICES']],
 ['t12','electron','test/v69-i2-tag-list.js',null,['T12_DUPLICATE_DETECTED_DURING_PREVIEW']],
 ['t13','node','test/v69-t13-adaptive-tail.js',null,['T13_HOURLY_TAIL_STEADY']],
 ['t14','node','test/v69-t14-t17-t20-t23.js',null,['T14_NO_BRACKET_PLACEHOLDER_CHAINS']],
 ['t17','node','test/v69-t14-t17-t20-t23.js',null,['ML服务: 可用（尚无本厂模型）']],
 ['t20','node','test/v69-t14-t17-t20-t23.js',null,['T20_SQLITE_UTC_EXPLICIT_ZONE']],
 ['t21','electron','test/v69-i2-tag-list.js',null,['T21_PREFILLED_COLUMNS_DISTINGUISHED']],
 ['t22','node','test/v68-s1-onboarding-steps.js',null,['T22_REOPEN_IMPORTED_PACK_SELECTS_MOST_RECENT']],

 ['t6census','node','scripts/inline-handler-census.js',null,['CdpGateway/src/renderer/index.html','内联处理器回潮']],
 ['t6-delete','node','test/v69-gateway-renderer.js',['--variant=delete','--only=t6'],['T6_DELETE_LEAVES_ONE_MODEL']],
 ['t6-duplicate','node','test/v69-gateway-renderer.js',['--variant=duplicate','--only=t6'],['T6_DUPLICATE_SAVE_UPDATES_EXISTING']],
 ['t15','node','test/v69-gateway-renderer.js',['--variant=failure'],['T15_FAILURE_INLINE_REASON']],
 ['t16','node','test/v69-gateway-renderer.js',['--variant=count'],['T16_REAL_COMPLETION_FOUR_RECOMMENDATIONS']],
 ['t18','node','test/v69-gateway-renderer.js',['--variant=i18n'],['T18_ENGLISH_VISIBLE_TEXT_NO_CHINESE']],
 ['t19','node','test/v69-gateway-renderer.js',['--variant=theme'],['T19_DEFAULT_FOLLOWS_SYSTEM']],
 ['t25','node','test/v69-t25-install-checklist.js',null,['T25_OLD_CHECKLIST_REDIRECTS_TO_CURRENT']],
 ['t23','node','test/v69-t14-t17-t20-t23.js',null,['T23_SANDBOX_STATUS_LOCAL_ONLY']],
];
const summary=[];
for(const [name,runtime,file,args,expected] of cases){
 if(process.argv.includes('--rework-only') && !['t1service','t2-queue','t7prefix','t7gatewayprefix','t8send','t8multi','t8hash'].includes(name))continue;
 const child=args?[file,...args]:['test/v69-n1-mutation-child.js',name,file];
 const r=spawnSync(runtime==='electron'?require('electron'):process.execPath,[...(runtime==='electron'?['--no-sandbox']:[]),...child],{cwd:root,encoding:'utf8',env:{...process.env,NODE_ENV:''},maxBuffer:32*1024*1024,timeout:90_000});
 const log=(r.stdout||'')+(r.stderr||'')+(r.error?.stack||'');fs.writeFileSync(path.join(folder,name+'.log'),log);fs.writeFileSync(path.join(folder,name+'.exit'),String(r.status??-1));
 const valid=r.status!==0&&expected.every(text=>log.includes(text))&&!log.includes('Mutation anchor missing');
 summary.push({name,exit:r.status,expected,valid});console.log(`${valid?'PASS':'FAIL'} counterexample ${name} exit=${r.status}`);if(!valid)console.error(log.slice(-1500));
}
fs.writeFileSync(path.join(folder,process.argv.includes('--rework-only')?'rework-summary.json':'summary.json'),JSON.stringify(summary,null,2));process.exit(summary.every(x=>x.valid)?0:1);
