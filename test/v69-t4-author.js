'use strict';
const fs=require('fs');
const path=require('path');
const Module=require('module');
if(process.argv.includes('--restore-author')) {
  const file=path.resolve(__dirname,'../dist/services/prompt-rendering-service.js');
  const source=fs.readFileSync(file,'utf8');
  const oldFragment='《${e.experience_title}》\n'.replace('\n','\\n');
  const newFragment='《${e.experience_title}》(${e.owner_expert_name})\n'.replace('\n','\\n');
  if(!source.includes(oldFragment)) throw new Error('T4 mutation anchor missing');
  const loaded=new Module(file,module); loaded.filename=file; loaded.paths=Module._nodeModulePaths(path.dirname(file));
  require.cache[file]=loaded; loaded._compile(source.replace(oldFragment,newFragment),file); loaded.loaded=true;
}
require('./v64-p3-prompt-desens');
