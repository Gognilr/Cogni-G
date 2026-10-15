'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),assert=require('assert');
const root='E:/GitHub/Cogni-G',out=root+'/docs/V6.8/取证/运行产物/DEF6-20261011';
const asar=require(root+'/node_modules/@electron/asar');
const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const resources=root+'/release/win-unpacked/resources';
const exe=resources+'/cognig-ml-release/ml_server/ml_server.exe';
const sha='fdd8e36b06d990b67adb694886993245c217b516055ef8b3d25e4b5e3d17a8fc';
assert.strictEqual(hash(exe),sha,'包内冻结侧车必须一致');
assert.strictEqual(hash(resources+'/seed-db/chemical-decision.db'),hash('E:/CogniG-scratch/fieldtest-seed-20261011-def6/chemical-decision.db'));
assert.deepStrictEqual(fs.readdirSync(resources+'/seed-db'),['chemical-decision.db'],'仅主库随包');
const validation=JSON.parse(fs.readFileSync(out+'/seed-validation.json','utf8'));
assert.strictEqual(validation.user_version,113);assert.strictEqual(validation.active_profiles,0);
assert.ok(fs.readFileSync(resources+'/industry-packs/fcc.cgpack').equals(fs.readFileSync(root+'/resources/industry-packs/fcc.cgpack')),'随包固定FCC领域背景必须逐字一致');
const archive=resources+'/app.asar';
const files=['src/renderer/human-labels.js','src/renderer/locales/en.js','dist/services/outbound/outbound-completion-processor.js','dist/services/outbound/outbound-narrative-coordinates.js','dist/services/task-context-builder.js','dist/repositories/recommendation-repository.js','dist/services/outbound/context-builders.js','dist/main/ipc/task.js','dist/main/bootstrap.js','dist/services/decryption-engine.js','dist/services/cdp-export-service.js',
 'dist/services/ml-engine-sample-service.js','dist/services/ml-engine-orchestrator.js','dist/services/import-data-group-service.js',
 'dist/services/historian-import-service.js','dist/services/outbound/outbound-identity-projection.js',
 'src/renderer/pages/page-settings.js','src/renderer/pages/page-task-center.js','src/renderer/pages/page-process-graph.js'];
for(const file of files)assert.ok(asar.extractFile(archive,file.split('/').join(path.sep)).equals(fs.readFileSync(path.join(root,file))),'包内源码不一致：'+file);
const installer=root+'/release/工智策 Setup 1.1.5.exe';
const result={installer,bytes:fs.statSync(installer).size,sha256:hash(installer),asar_sha256:hash(archive),ml_server_sha256:hash(exe),
 seed_sha256:hash(resources+'/seed-db/chemical-decision.db'),seed_validation:validation,source_files_verified:files,unsigned_fieldtest_only:true,real_provider_calls:0};
fs.writeFileSync(out+'/package-validation.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
