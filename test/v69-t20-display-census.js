'use strict';
const fs=require('fs'),path=require('path'),ts=require('typescript'),assert=require('assert');
const wrong=[];
function scan(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
 const file=path.join(dir,entry.name);if(entry.isDirectory()){scan(file);continue;}if(!entry.name.endsWith('.js'))continue;
 const source=fs.readFileSync(file,'utf8'),tree=ts.createSourceFile(file,source,99,true,ts.ScriptKind.JS);
 function visit(node){if(ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==='formatDate'&&node.arguments.some(arg=>/\b(?:created_at|updated_at|approved_at|imported_at|generated_at|archived_at|deleted_at|revoked_at|published_at)\b/.test(arg.getText(tree))))wrong.push(file+':'+(tree.getLineAndCharacterOfPosition(node.getStart(tree)).line+1));ts.forEachChild(node,visit);}
 visit(tree);
}}
scan('src/renderer');assert.deepEqual(wrong,[],'T20_KNOWN_UTC_METADATA_USES_UTC_FORMATTER');
console.log('PASS T20_KNOWN_UTC_METADATA_USES_UTC_FORMATTER (actual local formatting is tested separately)');
