'use strict';
const assert=require('node:assert/strict');
const Module=require('node:module');
const original=Module.prototype._compile;
Module.prototype._compile=function(source,filename){
 if(filename.replace(/\\/g,'/').endsWith('/dist/main/ipc/rule.js')) {
  const re=/try \{\s+ctx\.requireAdmin\(\);\s+\}\s+catch \(error\) \{\s+return \(0, ipc_result_1\.ipcErr\)\(error\?\.code \|\| 'UNAUTHORIZED', error\.message \|\| '仅管理员可维护专家经验'\);\s+\}/g;
  assert.equal([...source.matchAll(re)].length,2,'EXPERIENCE_AUTH_MUTATION_TWO_ANCHORS');
  source=source.replace(re,'');
 }
 return original.call(this,source,filename);
};
require('E:/GitHub/Cogni-G/test/v57-s3-rule-admin.js');