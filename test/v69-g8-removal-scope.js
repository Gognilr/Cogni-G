'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');

if(!process.versions.electron){
  const scratch=require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g8-removal-scope-20261018');
  fs.mkdirSync(scratch,{recursive:true});
  const dir=fs.mkdtempSync(path.join(scratch,'run-'));
  const env={...process.env,G8_REMOVE_SCOPE_DIR:dir,TEMP:dir,TMP:dir};
  delete env.NODE_ENV;delete env.ELECTRON_RUN_AS_NODE;
  let code=1;
  try{
    const result=require('node:child_process').spawnSync(require('electron'),['--no-sandbox',__filename],
      {cwd:root,env,stdio:'inherit',windowsHide:true});
    if(result.error)throw result.error;
    code=typeof result.status==='number'?result.status:1;
  }finally{
    assert.ok(path.resolve(dir).startsWith(path.resolve(scratch)+path.sep));
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:250});
  }
  process.exit(code);
}

const {app}=require('electron'),dir=process.env.G8_REMOVE_SCOPE_DIR;
app.setPath('userData',path.join(dir,'userData'));
app.whenReady().then(()=>{
  let database,passed=0,failed=0;
  const check=(name,fn)=>{try{fn();passed++;console.log('PASS '+name);}catch(e){failed++;console.error('FAIL '+name,e.stack||e);}};
  try{
    process.env.COGNIG_RUNTIME_MODE='PRODUCTION';
    database=require(path.join(root,'dist/main/database'));
    const db=database.initDatabase(path.join(dir,'remove-scope.db'));
    const packs=require(path.join(root,'dist/services/industry-pack-service'));
    const pack=packs.parsePackFile(fs.readFileSync(path.join(root,'resources/industry-packs/fcc.cgpack'),'utf8'));
    packs.importPack(db,{manifest:pack.manifest,payload:pack.payload},{strategy:'skip',packId:pack.manifest.pack_id});

    const fields=['fcc_feed_preheat_temp','fcc_riser_outlet_temp'];
    const registered=db.prepare(`SELECT field_code FROM field_dictionary WHERE field_code IN (?,?) AND process_code='fcc' AND data_type='number' ORDER BY field_code`)
      .all(...fields).map(row=>row.field_code);
    assert.deepEqual(registered,[...fields].sort(),'G8_REMOVE_SCOPE_REAL_FCC_TWO_NUMERIC_FIELDS');
    const count=20_000,start=Date.UTC(2026,9,1,0,0,0);
    const service=require(path.join(root,'dist/services/import-receipt-service'));
    const batchId=service.writeImportReceipt({fileName:'g8-remove-scope.csv',fileSha256:require('node:crypto').createHash('sha256').update('g8-remove-scope').digest('hex'),
      rowCount:count,timeFrom:'2026-10-01T00:00:00',timeTo:new Date(start+(count-1)*60_000).toISOString().slice(0,19),
      status:'imported',processCode:'fcc',importedBy:'G8移除范围回归',sourceDeclaredBy:'G8移除范围回归',sourceDeclaredAt:new Date().toISOString()},db);
    db.prepare("INSERT INTO historian_receipt_bindings(batch_id,reason,created_at) VALUES(?,'IMPORT',?)").run(batchId,new Date().toISOString());
    const writerPath=path.join(root,'dist/services/historian-compact-observation-writer.js');
    let writer;
    if(process.env.G8_REMOVE_SCOPE_MUTATION==='1'){
      const Module=require('node:module'),writerModule=new Module(writerPath,module);
      let source=fs.readFileSync(writerPath,'utf8');
      assert.ok(source.includes('${fieldFilter}')&&source.includes('.all(...scopeArgs)'),
        'G8_REMOVE_SCOPE_MUTATION_FOUND_SCOPED_SQL');
      source=source.replaceAll('${fieldFilter}','').replaceAll('.all(...scopeArgs)','.all(batchId)');
      writerModule.filename=writerPath;writerModule.paths=Module._nodeModulePaths(path.dirname(writerPath));writerModule._compile(source,writerPath);
      writer=writerModule.exports;
    }else writer=require(writerPath);
    const originalPrepare=db.prepare.bind(db),observed=[];
    db.prepare=function(sql){
      const statement=originalPrepare(sql);
      if(/SELECT\s+DISTINCT\s+c\.field_id\s*,\s*c\.sampled_second\s*,\s*f\.field_code[\s\S]*FROM\s+historian_observation_contributions\s+c/i.test(sql)){
        return new Proxy(statement,{get(target,key){
          if(key==='all')return (...args)=>{
            const rows=Reflect.apply(target.all,target,args);
            observed.push({count:rows.length,fieldCodes:[...new Set(rows.map(row=>row.field_code))],sql});
            return rows;
          };
          const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
        }});
      }
      return statement;
    };
    const rawPath=path.join(root,'dist/services/historian-raw-layer');
    let raw;
    if(process.env.G8_REMOVE_SCOPE_EXISTING_MUTATION==='1'){
      const Module=require('node:module'),rawPathJs=rawPath+'.js',rawModule=new Module(rawPathJs,module);
      let source=fs.readFileSync(rawPathJs,'utf8');
      const forced=source.replace(/const hasExistingFacts\s*=\s*!!db\.prepare\([\s\S]*?\)\.get\(batchId, batchId\);/,
        'const hasExistingFacts = true;');
      assert.notEqual(forced,source,'G8_REMOVE_SCOPE_EXISTING_MUTATION_FOUND_FACT_PROBE');
      rawModule.filename=rawPathJs;rawModule.paths=Module._nodeModulePaths(path.dirname(rawPathJs));rawModule._compile(forced,rawPathJs);
      raw=rawModule.exports;
    }else raw=require(rawPath);
    const binding={byTag:new Map(),ignored:new Set()};
    db.transaction(()=>{
      for(let fieldIndex=0;fieldIndex<fields.length;fieldIndex++){
        const fieldCode=fields[fieldIndex],tag=`G8-REMOVE-${fieldCode}`;
        raw.writeRawColumn(db,batchId,{tag,columnIndex:fieldIndex},(function*(){
          for(let i=0;i<count;i++)yield {sampledAt:new Date(start+i*60_000).toISOString().slice(0,19),value:100+fieldIndex*100+i%31};
        })());
        binding.byTag.set(raw.normalizeRawTag(tag),{field_code:fieldCode,scale:1,offset:0});
      }
      const result=raw.deriveReceiptFields(db,batchId,binding,new Set(fields));
      assert.equal(result.rejected,0,'G8_REMOVE_SCOPE_FIXTURE_DERIVES_CANONICAL_READINGS');
      assert.equal(result.created,count*fields.length,'G8_REMOVE_SCOPE_FIXTURE_HAS_EXPECTED_FIELD_ROWS');
    })();
    check('G8_REMOVE_SCOPE_FRESH_DERIVE_SKIPS_EMPTY_REMOVE_SCAN',()=>{
      assert.equal(observed.length,0,'G8_REMOVE_SCOPE_FRESH_DERIVE_ZERO_CONTRIBUTION_KEY_SELECTS');
    });

    observed.length=0;
    const repeated=db.transaction(()=>raw.deriveReceiptFields(db,batchId,binding,new Set(fields)))();
    check('G8_REMOVE_SCOPE_REDERIVE_SCANS_EXISTING_FACTS_BY_FIELD',()=>{
      assert.equal(repeated.rejected,0);
      assert.equal(observed.length,fields.length,'G8_REMOVE_SCOPE_REDERIVE_ONE_SCOPED_SELECT_PER_EXISTING_FIELD');
      assert.deepEqual(observed.map(row=>row.count),fields.map(()=>count),'G8_REMOVE_SCOPE_REDERIVE_MATERIALIZES_ONLY_SCOPED_EXISTING_KEYS');
      assert.ok(observed.every(row=>row.fieldCodes.length===1&&fields.includes(row.fieldCodes[0])),
        'G8_REMOVE_SCOPE_REDERIVE_SCOPES_EXISTING_KEY_SELECTS');
    });

    observed.length=0;

    const fieldBefore=field=>db.prepare(`SELECT COUNT(*) AS n FROM historian_observation_contributions c JOIN historian_field_keys f USING(field_id) WHERE c.batch_id=? AND f.field_code=?`).get(batchId,field).n;
    const sourcesBefore=field=>db.prepare(`SELECT COUNT(*) AS n FROM historian_observation_sources s JOIN historian_field_keys f USING(field_id) WHERE s.batch_id=? AND f.field_code=?`).get(batchId,field).n;
    check('G8_REMOVE_SCOPE_TARGET_ROWS_ONLY_MATERIALIZED',()=>{
      assert.equal(observed.length,0,'G8_REMOVE_SCOPE_CONTRIBUTION_QUERY_INSTRUMENTED');
      assert.throws(()=>db.transaction(()=>{
        writer.removeReceiptContribution(db,batchId,[fields[0]]);
        throw new Error('G8_REMOVE_SCOPE_FORCE_ROLLBACK');
      })(),/G8_REMOVE_SCOPE_FORCE_ROLLBACK/);
      assert.equal(observed.length,1,'G8_REMOVE_SCOPE_ONE_CONTRIBUTION_QUERY');
      assert.equal(observed[0].count,count,'G8_REMOVE_SCOPE_ONLY_TARGET_FIELD_ROWS_MATERIALIZED');
      assert.deepEqual(observed[0].fieldCodes,[fields[0]],'G8_REMOVE_SCOPE_NO_OTHER_FIELD_ROWS_MATERIALIZED');
    });
    check('G8_REMOVE_SCOPE_ROLLBACK_PRESERVES_BOTH_FIELD_CONTRIBUTIONS',()=>{
      assert.equal(fieldBefore(fields[0]),count);
      assert.equal(fieldBefore(fields[1]),count);
      assert.equal(sourcesBefore(fields[0]),count);
      assert.equal(sourcesBefore(fields[1]),count);
      const key=db.prepare('SELECT field_id,sampled_second FROM historian_observations o JOIN historian_field_keys f USING(field_id) WHERE f.field_code=? ORDER BY sampled_second LIMIT 1').get(fields[1]);
      assert.ok(key,'G8_REMOVE_SCOPE_UNSELECTED_FIELD_CANONICAL_READING_REMAINS');
      assert.ok(db.prepare('SELECT 1 FROM historian_observation_contributions WHERE field_id=? AND sampled_second=? AND batch_id=?').get(key.field_id,key.sampled_second,batchId),
        'G8_REMOVE_SCOPE_UNSELECTED_FIELD_CANDIDATE_REMAINS');
    });
  }catch(error){failed++;console.error('FAIL G8_REMOVE_SCOPE_SETUP',error.stack||error);}
  finally{
    if(database)database.closeDatabase();
    console.log(`G8_REMOVE_SCOPE passed=${passed} failed=${failed}`);
    app.exit(failed?1:0);
  }
});
