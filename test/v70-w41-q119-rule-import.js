'use strict';

// Q119: load the actual governance service, rule repository, Zod and SQLite.
// Substitutions: singleton database connection and audit sink join the same fixture transaction.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const ts = require('typescript');

const src = path.join(__dirname, '..', 'src') + path.sep;
let db, refuseAudit = false;
const originalLoad = Module._load;
const originalTs = Module._extensions['.ts'];
Module._extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const compiled = ts.transpileModule(source, {compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true,
  }});
  module._compile(compiled.outputText, filename);
};
Module._load = function(name, parent, isMain) {
  if (parent?.filename?.startsWith(src)) {
    if (name === '../main/database') return {getDatabase:() => db};
    if (name === './recommendation-repository') return {recommendationRepository:{}};
    if (name === '../repositories/audit-repository') return {auditRepository:{
      writeAuditLog(input) {
        if (refuseAudit) throw new Error('fixture audit failure');
        db.prepare('INSERT INTO audit_events VALUES (?,?)').run(input.action_code,input.detail_json);
      },
    }};
  }
  return originalLoad.call(this, name, parent, isMain);
};
let ConstraintRuleGovernanceService, ruleRepository;
try {
  ({ConstraintRuleGovernanceService} = require('../src/services/constraint-rule-governance-service.ts'));
  ({ruleRepository} = require('../src/repositories/rule-repository.ts'));
} finally {
  Module._load=originalLoad;
  if (originalTs) Module._extensions['.ts']=originalTs;
  else delete Module._extensions['.ts'];
}

const actor = {userId:14,name:'fixture-admin'};
const otherActor = {userId:15,name:'other-admin'};
const sheet = {name:'fictional.xlsx',sha256:'a'.repeat(64)};
const input = (code, more = {}) => ({
  rule_code:code, rule_name:'Fixture '+code, rule_type:'parameter_limit', target_scope_type:'metric',
  target_scope_code:'F_TEMP', trigger_expression:'F_TEMP <= 40', lower_bound:null, upper_bound:40,
  priority_level:'high', hit_action:'block', rule_description:null, enabled:true, ...more,
});
const has = code => !!db.prepare('SELECT 1 FROM constraint_rules WHERE rule_code=?').get(code);
function withDb(t) {
  db=new DatabaseSync(':memory:');
  db.transaction = fn => () => {
    db.exec('BEGIN');
    try { const result=fn(); db.exec('COMMIT'); return result; }
    catch(err) { db.exec('ROLLBACK'); throw err; }
  };
  db.exec(`
    CREATE TABLE constraint_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT, rule_code TEXT UNIQUE, rule_name TEXT, rule_type TEXT,
      target_scope_type TEXT, target_scope_code TEXT, trigger_expression TEXT, lower_bound REAL, upper_bound REAL,
      priority_level TEXT, hit_action TEXT, rule_description TEXT, enabled INTEGER, binding_form TEXT,
      binding_json TEXT, source TEXT DEFAULT 'manual'
    );
    CREATE TABLE audit_events (code TEXT, detail TEXT);
    CREATE TABLE field_dictionary (field_code TEXT PRIMARY KEY, process_code TEXT);
    INSERT INTO field_dictionary VALUES ('F_TEMP','fcc'),('F_SHARED',NULL);
  `);
  t.after(()=>{db.close();refuseAudit=false;});
  return new ConstraintRuleGovernanceService();
}

test('Q119 export round-trip ignores canonical JSON order and does not offer a write', t => {
  const service=withDb(t);
  const json=JSON.stringify({fields:['F_TEMP','F_SHARED'],method:'sum',lower:null,upper:40,unit:'L'});
  ruleRepository.createConstraintRule(input('SAME',{enabled:false,binding_form:'aggregate',binding_json:json}));
  const p=service.previewRows([input('SAME',{enabled:0,rule_description:' ',binding_form:'aggregate',
    binding_json:JSON.stringify({unit:'L',upper:40,lower:null,method:'sum',fields:['F_TEMP','F_SHARED']})})],sheet,actor);
  assert.equal(p.valid,true);
  assert.equal(p.preview_id,null);
  assert.equal(p.valid_rows,0);
  assert.equal(p.identical_rows,1);
  assert.deepEqual(p.conflicts,[]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_events').get().n,0);
});

test('Q119 preview classifies every row; only explicit skips add new data and never overwrite', t => {
  const service=withDb(t);
  const same=ruleRepository.createConstraintRule(input('SAME'));
  const conflict=ruleRepository.createConstraintRule(input('DIFFERENT'));
  const second=ruleRepository.createConstraintRule(input('SECOND',{enabled:false}));
  const p=service.previewRows([input('SAME'),input('DIFFERENT',{upper_bound:90}),input('NEW'),input('SECOND')],sheet,actor);
  assert.equal(p.valid,true);
  assert.equal(p.identical_rows,1);
  assert.equal(p.valid_rows,1);
  assert.deepEqual(p.conflicts,[{row:3,code:'DIFFERENT',fields:['upper_bound']},{row:5,code:'SECOND',fields:['enabled']}]);
  assert.throws(()=>service.commitPreview(p.preview_id,otherActor,[3,5]),{errorCode:'RULE_IMPORT_PREVIEW_NOT_FOUND'});
  for (const rows of [[],[3],[5],[3,3],[3,4,5]]) {
    assert.throws(()=>service.commitPreview(p.preview_id,actor,rows),{errorCode:'RULE_IMPORT_SKIP_CONFIRMATION_REQUIRED'});
    assert.equal(has('NEW'),false);
  }
  assert.deepEqual(service.commitPreview(p.preview_id,actor,[5,3]),{imported:1,skipped:3,file_sha256:sheet.sha256});
  assert.equal(ruleRepository.getConstraintRuleDetail(conflict.id).upper_bound,40);
  assert.equal(ruleRepository.getConstraintRuleDetail(second.id).enabled,0);
  assert.equal(has('NEW'),true);
  const audit=JSON.parse(db.prepare("SELECT detail FROM audit_events WHERE code='CONSTRAINT_RULES_IMPORTED'").get().detail);
  assert.deepEqual(audit.skipped,[
    {row:2,code:'SAME',id:same.id,reason:'identical'},
    {row:3,code:'DIFFERENT',id:conflict.id,reason:'explicit_skip'},
    {row:5,code:'SECOND',id:second.id,reason:'explicit_skip'},
  ]);
  assert.throws(()=>service.commitPreview(p.preview_id,actor,[3,5]),{errorCode:'RULE_IMPORT_PREVIEW_NOT_FOUND'});
});

test('Q119 stale equivalent or skipped row, late code and audit error each leave the batch intact', t => {
  const service=withDb(t);
  const a=ruleRepository.createConstraintRule(input('A'));
  const b=ruleRepository.createConstraintRule(input('B'));
  const rows=[input('A'),input('B',{upper_bound:90}),input('NEW_ONE'),input('NEW_TWO')];
  const validate=(changed,error)=>{
    const p=service.previewRows(rows,sheet,actor);
    assert.equal(p.valid,true);
    changed();
    assert.throws(()=>service.commitPreview(p.preview_id,actor,[3]),error);
    assert.equal(has('NEW_ONE'),false);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_events').get().n,0);
  };
  validate(()=>ruleRepository.updateConstraintRule(a.id,{upper_bound:80}),{errorCode:'RULE_IMPORT_CONFLICT'});
  ruleRepository.updateConstraintRule(a.id,{upper_bound:40});
  validate(()=>ruleRepository.updateConstraintRule(b.id,{enabled:false}),{errorCode:'RULE_IMPORT_CONFLICT'});
  ruleRepository.updateConstraintRule(b.id,{enabled:true});
  validate(()=>ruleRepository.createConstraintRule(input('NEW_TWO')),{errorCode:'RULE_IMPORT_CONFLICT'});
  db.prepare("DELETE FROM constraint_rules WHERE rule_code='NEW_TWO'").run();
  validate(()=>{refuseAudit=true;},/fixture audit failure/);
  assert.equal(has('NEW_TWO'),false);
});

test('Q119 invalid workbook and repeated row codes still reject the entire input', t => {
  const service=withDb(t);
  const p=service.previewRows([input('VALID'),input('VALID'),input('BAD',{enabled:'invalid'})],sheet,actor);
  assert.equal(p.valid,false);
  assert.equal(p.preview_id,null);
  assert.deepEqual(p.errors.map(({row,errorCode})=>[row,errorCode]),[[3,'DUPLICATE_RULE_CODE'],[4,'SCHEMA_VALIDATION_FAILED']]);
  assert.equal(has('VALID'),false);
});
