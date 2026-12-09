import type Database from 'better-sqlite3';
import { AuditActionCode } from '../shared/enums/audit';
import { wallTimeToEpochSeconds, epochSecondsToWallTime } from './historian-field-read-service';

export interface ObservationInput { fieldCode: string; sampledAt: string; value: number }
export interface ObservationKey { fieldId: number; sampledSecond: number }
export interface IngestResult { reused: number; created: number; conflicts: number; sourcesAdded: number; rejected: number }
export const observationKeyToken = (key: ObservationKey): string => `${key.fieldId}:${key.sampledSecond}`;

function equivalentNumericReading(left: number, right: number): boolean {
  return left === right || Math.abs(left - right) <= Math.max(Math.abs(left), Math.abs(right)) * 1e-9;
}

interface Statements {
  registerField: Database.Statement; field: Database.Statement; observation: Database.Statement;
  insertObservation: Database.Statement; insertContribution: Database.Statement; insertSource: Database.Statement;
  contributionCount: Database.Statement; hasSource: Database.Statement;
}
const statementCache = new WeakMap<object, Map<string, Database.Statement>>();
const hotStatements = new WeakMap<object, Statements>();
function prepare(db:Database.Database,sql:string):Database.Statement {
  let cache=statementCache.get(db);
  if(!cache){cache=new Map();statementCache.set(db,cache);}
  let statement=cache.get(sql);
  if(!statement){statement=db.prepare(sql);cache.set(sql,statement);}
  return statement;
}
function statements(db: Database.Database): Statements {
  const cached=hotStatements.get(db);if(cached)return cached;
  const result:Statements={
    registerField:prepare(db,'INSERT OR IGNORE INTO historian_field_keys(field_code) VALUES(?)'),
    field:prepare(db,'SELECT field_id FROM historian_field_keys WHERE field_code=?'),
    observation:prepare(db,'SELECT value FROM historian_observations WHERE field_id=? AND sampled_second=?'),
    insertObservation:prepare(db,'INSERT INTO historian_observations(field_id,sampled_second,value) VALUES(?,?,?)'),
    insertContribution:prepare(db,'INSERT OR IGNORE INTO historian_observation_contributions(field_id,sampled_second,batch_id,candidate_value) VALUES(?,?,?,?)'),
    insertSource:prepare(db,'INSERT OR IGNORE INTO historian_observation_sources(field_id,sampled_second,batch_id) VALUES(?,?,?)'),
    contributionCount:prepare(db,'SELECT COUNT(*) n FROM historian_observation_contributions WHERE field_id=? AND sampled_second=?'),
    hasSource:prepare(db,'SELECT 1 FROM historian_observation_sources WHERE field_id=? AND sampled_second=? AND batch_id=?'),
  };
  hotStatements.set(db,result);
  return result;
}

/** Caller owns the transaction. Only statements, never rollback-sensitive field IDs, survive an ingestion call. */
export function ingestObservations(db:Database.Database,batchId:number,rows:Iterable<ObservationInput>,
  options:{allowEmptyObservationKeys?:ReadonlySet<string>}={}):IngestResult {
  const sql=statements(db),fields=new Map<string,number>();
  const result:IngestResult={reused:0,created:0,conflicts:0,sourcesAdded:0,rejected:0};
  for(const row of rows){
    if(!Number.isFinite(row.value)){result.rejected++;continue;}
    const sampledSecond=wallTimeToEpochSeconds(row.sampledAt);
    let fieldId=fields.get(row.fieldCode);
    if(fieldId===undefined){
      sql.registerField.run(row.fieldCode);
      fieldId=(sql.field.get(row.fieldCode) as {field_id:number}).field_id;
      fields.set(row.fieldCode,fieldId);
    }
    const key={fieldId,sampledSecond};
    const existing=sql.observation.get(fieldId,sampledSecond) as {value:number}|undefined;
    if(!existing){
      sql.insertObservation.run(fieldId,sampledSecond,row.value);
      sql.insertContribution.run(fieldId,sampledSecond,batchId,row.value);
      sql.insertSource.run(fieldId,sampledSecond,batchId);
      result.created++;result.sourcesAdded++;continue;
    }
    if(!(sql.contributionCount.get(fieldId,sampledSecond) as {n:number}).n&&!options.allowEmptyObservationKeys?.has(observationKeyToken(key)))
      throw new Error('当前字段读数缺少可核验的原始贡献记录，无法完成重算');
    const hadSource=!!sql.hasSource.get(fieldId,sampledSecond,batchId);
    sql.insertContribution.run(fieldId,sampledSecond,batchId,row.value);
    rebuildObservation(db,key);
    if(!hadSource&&sql.hasSource.get(fieldId,sampledSecond,batchId))result.sourcesAdded++;
    if(equivalentNumericReading(existing.value,row.value))result.reused++;else result.conflicts++;
  }
  return result;
}

interface Candidate {batch_id:number;candidate_value:number}
function keyDescription(db:Database.Database,key:ObservationKey):{field_code:string;sampled_at:string}|null {
  const field=prepare(db,'SELECT field_code FROM historian_field_keys WHERE field_id=?').get(key.fieldId) as {field_code:string}|undefined;
  return field?{field_code:field.field_code,sampled_at:epochSecondsToWallTime(key.sampledSecond)}:null;
}

/** R43 has exactly one winner/decision algorithm for import, rederive, delete and adjudication. */
function rebuildObservation(db:Database.Database,key:ObservationKey):void {
  const obs=keyDescription(db,key);if(!obs)return;
  const candidates=prepare(db,`SELECT c.batch_id,c.candidate_value FROM historian_observation_contributions c
    JOIN historian_import_batches b ON b.batch_id=c.batch_id WHERE c.field_id=? AND c.sampled_second=?
    ORDER BY c.batch_id,c.candidate_value`).all(key.fieldId,key.sampledSecond) as Candidate[];
  if(!candidates.length)return;
  const available=new Set(candidates.map(c=>`${c.batch_id}\u0000${c.candidate_value}`));
  const decisions=prepare(db,`SELECT conflict_id,status,existing_batch,incoming_batch,existing_value,incoming_value
    FROM historian_observation_conflicts WHERE field_code=? AND sampled_at=? AND status<>'OPEN' ORDER BY conflict_id DESC`)
    .all(obs.field_code,obs.sampled_at) as Array<{conflict_id:number;status:string;existing_batch:number|null;incoming_batch:number;existing_value:number;incoming_value:number}>;
  const excluded=new Set<string>(),rejections=new Map<string,number>(),explicit=new Map<string,{conflictId:number;candidate:Candidate}>();
  for(const decision of decisions){
    if(decision.existing_batch==null||!available.has(`${decision.existing_batch}\u0000${decision.existing_value}`)||
      !available.has(`${decision.incoming_batch}\u0000${decision.incoming_value}`))continue;
    if(decision.status==='REJECTED'){
      const token=`${decision.incoming_batch}\u0000${decision.incoming_value}`;
      if(!rejections.has(token))rejections.set(token,decision.conflict_id);
      excluded.add(token);continue;
    }
    if(decision.status==='RESOLVED_REPLACE'||decision.status==='RESOLVED_KEEP'){
      const batch=decision.status==='RESOLVED_REPLACE'?decision.incoming_batch:decision.existing_batch;
      const value=decision.status==='RESOLVED_REPLACE'?decision.incoming_value:decision.existing_value;
      const selected=candidates.find(c=>c.batch_id===batch&&c.candidate_value===value);
      if(selected){const token=`${selected.batch_id}\u0000${selected.candidate_value}`;
        if(!explicit.has(token))explicit.set(token,{conflictId:decision.conflict_id,candidate:selected});}
    }
  }
  for(const[token,choice]of explicit){const rejection=rejections.get(token);if(rejection!==undefined&&choice.conflictId>rejection)excluded.delete(token);}
  const chosen=[...explicit.values()].sort((a,b)=>b.conflictId-a.conflictId).find(choice=>!excluded.has(`${choice.candidate.batch_id}\u0000${choice.candidate.candidate_value}`));
  const winner=chosen?.candidate??candidates.find(c=>!excluded.has(`${c.batch_id}\u0000${c.candidate_value}`));
  if(!winner)throw new Error(`观测 ${obs.field_code}@${obs.sampled_at} 的有效候选均被明确驳回，拒绝无候选规范化`);
  prepare(db,'UPDATE historian_observations SET value=? WHERE field_id=? AND sampled_second=?').run(winner.candidate_value,key.fieldId,key.sampledSecond);
  prepare(db,'DELETE FROM historian_observation_sources WHERE field_id=? AND sampled_second=?').run(key.fieldId,key.sampledSecond);
  const insert=statements(db).insertSource;
  for(const candidate of candidates)if(candidate.candidate_value===winner.candidate_value&&!excluded.has(`${candidate.batch_id}\u0000${candidate.candidate_value}`))
    insert.run(key.fieldId,key.sampledSecond,candidate.batch_id);
  prepare(db,"DELETE FROM historian_observation_conflicts WHERE field_code=? AND sampled_at=? AND status='OPEN'").run(obs.field_code,obs.sampled_at);
  for(const candidate of candidates){
    if(equivalentNumericReading(candidate.candidate_value,winner.candidate_value)||excluded.has(`${candidate.batch_id}\u0000${candidate.candidate_value}`))continue;
    const prior=prepare(db,`SELECT 1 FROM historian_observation_conflicts WHERE field_code=? AND sampled_at=? AND status<>'OPEN'
      AND ((incoming_batch=? AND incoming_value=? AND existing_batch=? AND existing_value=?)
        OR (existing_batch=? AND existing_value=? AND incoming_batch=? AND incoming_value=?))`)
      .get(obs.field_code,obs.sampled_at,candidate.batch_id,candidate.candidate_value,winner.batch_id,winner.candidate_value,
        candidate.batch_id,candidate.candidate_value,winner.batch_id,winner.candidate_value);
    if(!prior)prepare(db,`INSERT INTO historian_observation_conflicts(field_code,sampled_at,existing_value,incoming_value,existing_batch,incoming_batch,status)
      VALUES(?,?,?,?,?,?,'OPEN')`).run(obs.field_code,obs.sampled_at,winner.candidate_value,candidate.candidate_value,winner.batch_id,candidate.batch_id);
  }
}

export function removeReceiptContribution(db:Database.Database,batchId:number,fields?:Iterable<string>,options:{preserveEmpty?:boolean}={}):ObservationKey[]{
  const allowed=fields?new Set(fields):null;
  const fieldFilter=allowed?` AND f.field_code IN (${[...allowed].map(()=>'?').join(',')||'NULL'})`:'';
  const scopeArgs=[batchId,...(allowed??[])];
  const rows=prepare(db,`SELECT DISTINCT c.field_id,c.sampled_second,f.field_code FROM historian_observation_contributions c
    JOIN historian_field_keys f USING(field_id) WHERE c.batch_id=?${fieldFilter}`).all(...scopeArgs) as Array<{field_id:number;sampled_second:number;field_code:string}>;
  const unproved=prepare(db,`SELECT f.field_code FROM historian_observation_sources s
    JOIN historian_field_keys f USING(field_id)
    JOIN historian_observations o USING(field_id,sampled_second)
    WHERE s.batch_id=?${fieldFilter} AND NOT EXISTS(SELECT 1 FROM historian_observation_contributions c
      WHERE c.field_id=s.field_id AND c.sampled_second=s.sampled_second AND c.batch_id=s.batch_id AND c.candidate_value=o.value)`)
    .all(...scopeArgs) as Array<{field_code:string}>;
  if(unproved.length)throw new Error('回执读数缺少可核验的原始贡献记录，无法完成删除或重算');
  const keys=rows.map(row=>({fieldId:row.field_id,sampledSecond:row.sampled_second}));
  const remove=prepare(db,'DELETE FROM historian_observation_contributions WHERE field_id=? AND sampled_second=? AND batch_id=?');
  const count=statements(db).contributionCount;
  for(const key of keys)remove.run(key.fieldId,key.sampledSecond,batchId);
  for(const key of keys){
    if((count.get(key.fieldId,key.sampledSecond) as {n:number}).n)rebuildObservation(db,key);
    else if(options.preserveEmpty)prepare(db,'DELETE FROM historian_observation_sources WHERE field_id=? AND sampled_second=?').run(key.fieldId,key.sampledSecond);
    else pruneEmptyObservationKeys(db,[key]);
  }
  return keys;
}

export function pruneEmptyObservationKeys(db:Database.Database,keys:Iterable<ObservationKey>):void {
  const visited=new Set<string>();
  for(const key of keys){
    const token=observationKeyToken(key);if(visited.has(token))continue;visited.add(token);
    if(prepare(db,'SELECT 1 FROM historian_observation_contributions WHERE field_id=? AND sampled_second=? LIMIT 1').get(key.fieldId,key.sampledSecond))continue;
    const description=keyDescription(db,key);if(!description)continue;
    prepare(db,"DELETE FROM historian_observation_conflicts WHERE field_code=? AND sampled_at=? AND status='OPEN'").run(description.field_code,description.sampled_at);
    prepare(db,'DELETE FROM historian_observation_sources WHERE field_id=? AND sampled_second=?').run(key.fieldId,key.sampledSecond);
    prepare(db,'DELETE FROM historian_observations WHERE field_id=? AND sampled_second=?').run(key.fieldId,key.sampledSecond);
  }
  for(const fieldId of new Set([...visited].map(token=>Number(token.split(':')[0]))))
    prepare(db,'DELETE FROM historian_field_keys WHERE field_id=? AND NOT EXISTS(SELECT 1 FROM historian_observations o WHERE o.field_id=historian_field_keys.field_id)').run(fieldId);
}

export function resolveObservationConflict(db:Database.Database,conflictId:number,resolution:'RESOLVED_KEEP'|'RESOLVED_REPLACE'|'REJECTED',resolvedBy:string,note?:string):void {
  const { auditRepository } = require('../repositories/audit-repository') as typeof import('../repositories/audit-repository');
  const operator=typeof resolvedBy==='string'?resolvedBy.trim():'';if(!operator)throw new Error('冲突裁决必须记录裁决人');
  const conflict=prepare(db,'SELECT * FROM historian_observation_conflicts WHERE conflict_id=?').get(conflictId) as
    {field_code:string;sampled_at:string;existing_value:number;incoming_value:number;existing_batch:number|null;incoming_batch:number;status:string}|undefined;
  if(!conflict)throw new Error(`冲突记录不存在：${conflictId}`);
  if(conflict.status!=='OPEN')throw new Error(`冲突记录已裁决（${conflict.status}），不能重复处理`);
  db.transaction(()=>{
    prepare(db,'UPDATE historian_observation_conflicts SET status=?,resolved_by=?,resolved_at=?,resolution_note=? WHERE conflict_id=?')
      .run(resolution,operator,new Date().toISOString(),note??null,conflictId);
    const row=prepare(db,'SELECT field_id FROM historian_field_keys WHERE field_code=?').get(conflict.field_code) as {field_id:number}|undefined;
    if(row)rebuildObservation(db,{fieldId:row.field_id,sampledSecond:wallTimeToEpochSeconds(conflict.sampled_at)});
    auditRepository.writeAuditLog({action_code:AuditActionCode.OBSERVATION_CONFLICT_RESOLVED,action_target_type:'historian_observation_conflict',action_target_id:conflictId,
      operator_name:operator,detail_json:JSON.stringify({resolution,field_code:conflict.field_code,sampled_at:conflict.sampled_at,existing_value:conflict.existing_value,
        incoming_value:conflict.incoming_value,existing_batch:conflict.existing_batch,incoming_batch:conflict.incoming_batch,note:note??null})});
  })();
}
