'use strict';
const fs=require('fs'),Module=require('module'),assert=require('assert');
const ts=require('E:/GitHub/Cogni-G/node_modules/typescript');
const original=Module.prototype._compile;
Module.prototype._compile=function(source,filename){
 if(filename.replace(/\\/g,'/').endsWith('/dist/services/graph-replay-service.js')){
  let text=fs.readFileSync('E:/GitHub/Cogni-G/src/services/graph-replay-service.ts','utf8');
  if(process.env.FILE_REPLAY_MUTATION==='1'){
   const a=text.indexOf('const evidenceStart = parseFileEvidenceTime(auth.evidence_window_start)');
   const b=text.indexOf('const bucketCount = boundedBucketCount(input.bucketCount)',a);
   assert(a>=0&&b>a,'FILE_REPLAY_MUTATION_REGION');
   let region=text.slice(a,b);assert.equal((region.match(/parseFileEvidenceTime\(/g)||[]).length,4,'FILE_REPLAY_MUTATION_FOUR_BOUNDS');
   region=region.replaceAll('parseFileEvidenceTime(', 'parseInstant(').replaceAll('getUTC','get');text=text.slice(0,a)+region+text.slice(b);
  }
  source=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
 }
 return original.call(this,source,filename);
};
require('E:/GitHub/Cogni-G/test/v68-z1-file-evidence-graph.js');
