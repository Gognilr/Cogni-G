'use strict';
const assert = require('node:assert/strict');
const Module = require('node:module');
const original = Module.prototype._compile;
Module.prototype._compile = function(source,filename){
 if(filename.replace(/\\/g,'/').endsWith('/dist/main/migrations/v117.js')) {
  const re=/    if \(db\.prepare\("SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_observation_contributions'"\)\.get\(\)\) \{\s*verifyV117ObservationContributions\(db\);\s*return;\s*\}/g;
  assert.equal([...source.matchAll(re)].length,1,'V117_REENTRY_MUTATION_ANCHOR_ONCE');
  source=source.replace(re,'');
 }
 return original.call(this,source,filename);
};
require('E:/GitHub/Cogni-G/test/v69-g11-migration.js');