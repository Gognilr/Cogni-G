const fs=require('fs'),cp=require('child_process'),assert=require('assert');const d=__dirname;assert.ok(!fs.existsSync(d+'/.keys'));
const child=cp.spawn(d+'/license-tool.exe',[],{cwd:d,windowsHide:true,stdio:['pipe','pipe','pipe']});let out='',err='',sent=0,offset=0;
const steps=['4','2','0'];
const timer=setTimeout(()=>{child.kill();console.error('SMOKE_TIMEOUT');process.exitCode=1;},15000);
child.stdout.on('data',buf=>{out+=buf.toString('utf8');if(out.slice(offset).includes('选择操作 [0-5]：')){offset=out.length;if(sent<steps.length)child.stdin.write(steps[sent++]+'\n');}});
child.stderr.on('data',b=>err+=b.toString('utf8'));
child.on('error',e=>{clearTimeout(timer);throw e});
child.on('close',code=>{clearTimeout(timer);fs.writeFileSync(d+'/smoke.log',out+err);assert.strictEqual(code,0);assert.strictEqual(sent,3);assert.ok(out.includes('暂无颁发记录'));assert.ok(out.includes('找不到私钥'));assert.ok(out.includes('再见'));assert.ok(!fs.existsSync(d+'/.keys'));const r={exit:code,checks:5,menuOpened:true,emptyRecordsHandled:true,missingPrivateKeyRejected:true,cleanExit:true,noKeysDirectoryCreated:true};fs.writeFileSync(d+'/smoke.json',JSON.stringify(r,null,2));console.log(JSON.stringify(r));});
