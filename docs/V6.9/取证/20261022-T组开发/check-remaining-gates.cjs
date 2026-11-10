'use strict';
// Diagnostic continuation only. This never substitutes for npm run verify.
const fs=require('fs'),path=require('path'),{spawnSync}=require('child_process');
const root=path.resolve(__dirname,'../../../..'),pkg=require(path.join(root,'package.json'));
const steps=pkg.scripts[process.argv[3] || 'verify:body'].split(' && ');
const start=steps.indexOf(process.argv[2] || 'npm run test:v61-b7-historian-runtime-preview');
if(start<0)throw Error('Missing continuation anchor');
for(const command of steps.slice(start)){
 console.log('\nDIAGNOSTIC '+command);
 const args=command.startsWith('npm run ')?['C:/Program Files/nodejs/node_modules/npm/bin/npm-cli.js','run',command.slice(8)]:command.startsWith('node ')?command.slice(5).split(' '):null;
 if(!args)throw Error('Unsupported diagnostic command '+command);
 const result=spawnSync(process.execPath,args,{cwd:root,stdio:'inherit',env:{...process.env,NODE_ENV:''}});
 console.log('DIAGNOSTIC_EXIT '+result.status+' '+command);
 if(result.status!==0)process.exit(result.status??1);
}
console.log('DIAGNOSTIC_TAIL_PASSED; final full verify still required');
