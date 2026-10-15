const fs=require('fs'),path=require('path'),crypto=require('crypto'),{spawnSync}=require('child_process');
const root='E:/GitHub/Cogni-G',dir=root+'/docs/V6.8/取证/运行产物/DEF6-20261011';
const file=root+'/dist/services/outbound/outbound-completion-processor.js';
const original=fs.readFileSync(file),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const text=original.toString(),pattern=/finalPayload = \(0, outbound_narrative_coordinates_1\.restoreRecommendationNarrativeCoordinates\)\(taskId, responsePayload, \{ \.\.\.echoed, recommendations: filteredPayload\.recommendations \}, operatorName\);/;
if(!pattern.test(text))throw Error('Mutation anchor missing; no changes');
const env={...process.env,DEF6_RECEIPT_DIR:dir,DEF6_RECEIPT_NAME:'mutation'};delete env.ELECTRON_RUN_AS_NODE;
let child;
try{
  fs.writeFileSync(file,text.replace(pattern,'finalPayload = { ...echoed, recommendations: filteredPayload.recommendations };'));
  child=spawnSync(root+'/node_modules/electron/dist/electron.exe',['--no-sandbox','test/v68-def6-narrative-coordinates.js'],{cwd:root,env,encoding:'utf8',windowsHide:true,timeout:60000});
  const log=(child.stdout||'')+(child.stderr||'');fs.writeFileSync(dir+'/mutation.log',log);fs.writeFileSync(dir+'/mutation.exit',String(child.status)+'\n');
  if(child.error||child.status!==1||!log.includes('FAIL DEF6_RANGE_LOCAL_TEXT_950')||!log.includes('FAIL DEF6_REASONING_LOCAL_TEXT_955'))throw Error('Mutation did not fail on required assertions');
}finally{fs.writeFileSync(file,original);fs.writeFileSync(dir+'/mutation-restoration.json',JSON.stringify({before_sha256:sha(original),after_sha256:sha(fs.readFileSync(file)),byte_equal:original.equals(fs.readFileSync(file)),product_source_changed:false},null,2));}
console.log('Named coordinate assertions red at exit 1; compiled processor restored byte for byte');
