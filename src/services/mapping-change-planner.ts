import type Database from 'better-sqlite3';
import { z } from 'zod';
import { SourceMappingEntrySchema, SourceProfileService, type SourceProfileActor } from './source-profile-service';
import { OperatorMappingChoiceSchema, OperatorMappingConfirmationService } from './operator-mapping-confirmation-service';
import { AutomaticMappingDecisionService } from './automatic-mapping-decision-service';
import { MappingRevisionService } from './mapping-revision-service';
import { MappingExceptionRepository } from '../repositories/mapping-exception-repository';
import { MappingRevisionRepository, mappingSha256, normalizeMappingRawTag as norm } from '../repositories/mapping-revision-repository';
import { readColumnMappingChoices,writeColumnMappingChoice } from './column-mapping-choices';
import { readAffectedTasks } from './source-mapping-affected-tasks';
import { previewRebind } from './historian-rebind-service';
import type { MappingMode } from '../shared/types/mapping-change';
const version=z.number().int().positive(), revision=z.number().int().nonnegative();
const rule=SourceMappingEntrySchema.pick({field_code:true,scale_factor:true,offset_value:true,source_unit:true,target_unit:true});
export const DraftSchema=z.discriminatedUnion('entry',[
  z.object({entry:z.literal('STUDIO'),profile_id:z.string().uuid(),profile_version:version,expected_mapping_revision:revision,mappings:z.array(SourceMappingEntrySchema).min(1).max(5000)}).strict(),
  z.object({entry:z.literal('RECEIPT'),batch_id:version,expected_mapping_revision:revision,choice:OperatorMappingChoiceSchema}).strict(),
  z.object({entry:z.literal('EXCEPTION'),exception_id:z.string().uuid(),expected_row_revision:version,rule}).strict(),
]);
export type MappingDraft=z.infer<typeof DraftSchema>;
export class ChangeError extends Error {constructor(public readonly errorCode:string,message:string){super(message);}}
export function fail(code:string,message:string):never {throw new ChangeError(code,message);}
type Mapping=z.infer<typeof SourceMappingEntrySchema>;
interface Profile {profile_id:string;version:number;process_code:string;current_mapping_revision:number;status:string}
const canonical=(m:Mapping)=>({...m,raw_tag_normalized:norm(m.raw_tag),source_unit:m.source_unit??null,target_unit:m.target_unit??null,legacy_mapping_id:m.legacy_mapping_id??null});
const describe=(m:Mapping|undefined)=>m ? [m.field_code,m.source_unit??'—',m.target_unit??'—','×'+m.scale_factor,'+'+m.offset_value,'优先 '+m.authority_rank,'替代 '+m.substitution_order].join(' / ') : null;
export interface PlannerAccess { process:(p:string)=>void; receipt:(id:number)=>void; task:(id:number)=>boolean }
export function prepareChange(db:Database.Database,draft:MappingDraft,access:PlannerAccess,profiles:SourceProfileService,mode:MappingMode) {
  const repo=new MappingRevisionRepository(db), exRepo=new MappingExceptionRepository(db);
  let profileId:string, profileVersion:number;
  let ex:ReturnType<MappingExceptionRepository['get']>=null;
  if(draft.entry==='EXCEPTION'){
    ex=exRepo.get(draft.exception_id);
    if(!ex?.profile_id||!ex.profile_version||!ex.process_code)fail('R59_SCOPE','例外或其来源范围不可用');
    access.process(ex.process_code);
    if(ex.import_batch_id!=null)access.receipt(ex.import_batch_id);
    if(ex.row_revision!==draft.expected_row_revision||!['OPEN','ASSIGNED','PENDING_APPROVAL'].includes(ex.status))fail('R59_STALE','例外已发生变化，请重新预览');
    profileId=ex.profile_id;profileVersion=ex.profile_version;
  }else if(draft.entry==='RECEIPT'){
    access.receipt(draft.batch_id);
    const ledger=db.prepare('SELECT profile_id,profile_version FROM historian_receipt_bindings WHERE batch_id=? ORDER BY id DESC LIMIT 1').get(draft.batch_id) as {profile_id:string|null;profile_version:number|null}|undefined;
    if(!ledger?.profile_id||!ledger.profile_version)fail('R59_SCOPE','回执没有可验证的来源档案');
    profileId=ledger.profile_id;profileVersion=ledger.profile_version;
  }else{profileId=draft.profile_id;profileVersion=draft.profile_version;}
  const profile=db.prepare('SELECT profile_id,version,process_code,current_mapping_revision,status FROM source_profiles WHERE profile_id=? AND version=?').get(profileId,profileVersion) as Profile|undefined;
  if(!profile)fail('R59_SCOPE','来源档案不可用');
  access.process(profile.process_code);
  if(ex&&ex.process_code!==profile.process_code)fail('R59_SCOPE','例外工艺与来源不匹配');
  const base=profile.current_mapping_revision;
  if(profile.status!=='approved'||(draft.entry!=='EXCEPTION'&&base!==draft.expected_mapping_revision))fail('R59_STALE','来源版本已变化，请重新预览');
  const revisions=new MappingRevisionService(repo,{write(){throw Error('read-only mapping preview');}});
  const prior=(base?repo.readMappings(profileId,profileVersion,base):[]).map(({raw_tag_normalized:_tag,...m})=>SourceMappingEntrySchema.parse(m));
  let rows:Mapping[], ignored:string[]=[], override:{tag:string;choice:'IGNORED'|'DEFERRED'|'MAPPED'}|undefined;
  let beforeEnqueue:((revision:number,actor:SourceProfileActor)=>void)|undefined;
  if(draft.entry==='RECEIPT'){
    const confirmations=new OperatorMappingConfirmationService(db,profiles,revisions);
    const candidates=new AutomaticMappingDecisionService(db);
    const p=confirmations.planColumnMapping({batch_id:draft.batch_id,choice:draft.choice,expected_mapping_revision:base},(column,process)=>candidates.changeCandidates(column,process));
    rows=p.mappings;override=p.override;ignored=p.retainedIgnored;beforeEnqueue=p.beforeEnqueue;
  }else if(draft.entry==='STUDIO'){rows=draft.mappings;}
  else{
    const exception=ex!,field=exRepo.targetField(draft.rule.field_code,profile.process_code);
    if(!field||!field.bound_to_process||(field.process_code&&field.process_code!==profile.process_code)||(field.unit&&draft.rule.target_unit&&field.unit.toLowerCase()!==draft.rule.target_unit.toLowerCase()))fail('R59_RULE','字段、单位与工艺不匹配');
    const next=SourceMappingEntrySchema.parse({...draft.rule,raw_tag:exception.raw_tag,target_unit:draft.rule.target_unit??field.unit??null});
    rows=prior.filter(m=>norm(m.raw_tag)!==norm(exception.raw_tag)).concat(next);
  }
  rows=rows.map(m=>SourceMappingEntrySchema.parse(m)).sort((a,b)=>norm(a.raw_tag).localeCompare(norm(b.raw_tag)));
  const scope=revisions.previewRevisionImpact({profile_id:profileId,profile_version:profileVersion,expected_mapping_revision:base,proposed_mappings:rows});
  const choices=readColumnMappingChoices(db,profileId,profileVersion,base);
  const priorChoices=new Map(choices);
  if(override)choices.set(override.tag,override.choice);
  const oldMap=new Map(prior.map(m=>[norm(m.raw_tag),m])),newMap=new Map(rows.map(m=>[norm(m.raw_tag),m]));
  const tags=new Set(scope.impact_scope.changed_raw_tags);
  if(override)tags.add(override.tag);
  // Existing DEFERRED/IGNORED choices must not silently shadow a newly approved target.
  // Explicit deletions must not resurrect a template mapping on the next scan.
  if(draft.entry!=='RECEIPT'){
    const updates=new Map<string,'MAPPED'|'DEFERRED'>();
    for(const tag of tags){const ch=newMap.has(tag)?'MAPPED':'DEFERRED';choices.set(tag,ch);updates.set(tag,ch);}
    beforeEnqueue=(revision)=>{for(const [tag,ch] of updates)writeColumnMappingChoice(db,profileId,profileVersion,revision,tag,ch);};
  }
  if(tags.size===0)fail('R59_NOOP','映射没有变化');
  const changes=[...tags].sort().map(tag=>({raw_tag:tag,before:priorChoices.get(tag)==='IGNORED'?'不导入':priorChoices.get(tag)==='DEFERRED'?'以后再说':describe(oldMap.get(tag)),
    after:choices.get(tag)==='IGNORED'?'不导入':choices.get(tag)==='DEFERRED'?'以后再说':describe(newMap.get(tag))}));
  const normalized=rows.map(canonical);
  const history=previewRebind(db,profileId,profileVersion,normalized,ignored,choices);
  const tasks=readAffectedTasks(db,history.affected);
  const allowedTasks=new Map(tasks.filter(t=>access.task(t.task_id)).map(t=>[t.task_id,{task_id:t.task_id,task_name:t.task_name}]));
  const fields=[...new Set([...history.fields,...[...tags].flatMap(t=>[oldMap.get(t)?.field_code,newMap.get(t)?.field_code].filter((x):x is string=>!!x))])].sort();
  const preview_hash=mappingSha256({v:1,mode,entry:draft.entry,source:draft.entry==='RECEIPT'?draft.batch_id:draft.entry==='EXCEPTION'?[draft.exception_id,draft.expected_row_revision]:null,profileId,profileVersion,base,process:profile.process_code,scope:scope.impact_scope_sha256,normalized,override:override??null,ignored,choices:[...choices].sort(),history,tasks:tasks.map(t=>[t.task_id,t.batch_id])});
  return {profile,rows,beforeEnqueue,forced:!!override,fields,scopeHash:scope.impact_scope_sha256,preview:{preview_hash,mode,base_revision:base,changed_tags:changes.map(c=>c.raw_tag),changes,scanned_receipts:history.scanned.length,affected_receipts:history.affected.length,unavailable_receipts:history.unavailable.length,
    affected_tasks:new Set(tasks.map(t=>t.task_id)).size,visible_tasks:[...allowedTasks.values()]}};
}
