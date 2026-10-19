'use strict';
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const target = path.resolve(process.env.COGNIG_REPO_ROOT, 'test/v67-j14-import-data-origin.js');
const originalCompile = Module.prototype._compile;
Module.prototype._compile = function compileWithSoftExitMutation(content, filename) {
  if (path.resolve(filename) === target) {
    const pattern = /function hardExit\(code\) \{[\s\S]*?\n\}/;
    if (!pattern.test(content)) throw new Error('J14_HARD_EXIT_MUTATION_ANCHOR_MISSING');
    content = content.replace(pattern, 'function hardExit(code) { process.exitCode = code; }');
    console.log('J14_HARD_EXIT_MUTATION_APPLIED');
  }
  return originalCompile.call(this, content, filename);
};
process.env.J14_RUN_DIRECT = '1';
process.env.J14_HARD_EXIT_NEGATIVE_CONTROL = '1';
require(target);
console.log(`J14_MUTATION_RETURNED_CODE=${process.exitCode}`);