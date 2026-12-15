import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { UtcTimestamp } from '../shared/contracts/timestamp';
import { DraftSchema, fail, prepareChange, type MappingDraft, type PlannerAccess } from './mapping-change-planner';
import { SourceProfileService } from './source-profile-service';
import { MappingExceptionRepository } from '../repositories/mapping-exception-repository';
import { MappingRevisionRepository, stableMappingJson } from '../repositories/mapping-revision-repository';
import type { MappingMode, MappingProposal, MappingPreview, MappingActions } from '../shared/types/mapping-change';
const sha=z.string().regex(/^[0-9a-f]{64}$/), id=z.guid(), reason=z.string().trim().min(1).max(500);
export const Query=z.object({proposal_id:id}).strict();
export const SourcesInput=z.object({}).strict();
export const SourceInput=z.object({profile_id:id,version:z.number().int().positive()}).strict();
export const WorklistInput=z.object({before:UtcTimestamp.optional(),limit:z.number().int().min(1).max(100).default(100),cursor:z.guid().optional()}).strict();
export const PreviewInput=z.object({draft:DraftSchema}).strict();
export const SubmitInput=PreviewInput.extend({preview_hash:sha,reason,request_id:id}).strict();
export const DecisionInput=Query.extend({preview_hash:sha,decision:z.enum(['APPROVE','REJECT','WITHDRAW']),reason}).strict();
type Actor={id:number;name:string};
export interface ChangeSession extends PlannerAccess {actor:()=>Actor; mode:()=>MappingMode; stepUp:(token:string)=>void}
interface Row {proposal_id:string;request_id:string;entry:MappingDraft['entry'];profile_id:string;profile_version:number;process_code:string;base_revision:number;proposer_id:number;proposer_name:string;draft_json:string;fields_json:string;preview_hash:string;reason:string;status:MappingProposal['status'];created_at:string;decider_id:number|null;decision_reason:string|null;mapping_revision:number|null;rebind_job_id:string|null}
export const accessDenied=(e:unknown)=>['ENTITY_ACCESS_DENIED','ENTITY_NOT_FOUND','R59_SCOPE','R59_DENIED'].includes(String((e as {errorCode?:string;code?:string})?.errorCode||(e as {code?:string})?.code));
const stalePlan=(e:unknown)=>['R59_STALE','R59_NOOP','R59_RULE','OPERATOR_MAPPING_CANDIDATE_INVALID','OPERATOR_MAPPING_PROFILE_STALE','OPERATOR_MAPPING_CHANGE_NOOP','OPERATOR_MAPPING_PROFILE_INVALID','MAPREV_REVISION_CONFLICT'].includes(String((e as {errorCode?:string})?.errorCode));
type Audit=(code:string,id:string,actor:Actor,detail:Record<string,unknown>)=>void;
export class MappingChangeGovernance {
  constructor(private readonly db:Database.Database,private readonly profiles:SourceProfileService,private readonly session:ChangeSession,private readonly audit:Audit){}
  private actor():Actor {
    const actor=this.session.actor(),row=this.db.prepare('SELECT display_name,username,account_kind,is_active FROM users WHERE id=?').get(actor.id) as {display_name:string;username:string;account_kind:string;is_active:number}|undefined;
    if(!row||row.is_active!==1||row.account_kind==='system')fail('R59_DENIED','必须由当前有效的个人账号操作');
    return {id:actor.id,name:row.display_name||row.username};
  }
  private plan(draft:MappingDraft){return prepareChange(this.db,draft,this.session,this.profiles,this.session.mode());}
  private resources(id:string,version:number,fields:string[]){return (fields.length?fields:['*']).map(f=>'mapping:'+id+'@'+version+':'+f);}
  private authority(actor:Actor,owner:number,id:string,version:number,process:string,fields:string[]){
    const mode=this.session.mode();
    if(mode==='single_user')return owner===actor.id?{mode,kind:'EXPLICIT_SELF',grants:[] as string[]}:null;
    // Exact, opt-in IDs only. Even historical FIELD_SEMANTIC "*" or ordinary field grants must NOT match here.
    // A profile-wide mapping:<uuid>@<version>:* is itself a deliberate grant, with an exact process.
    const prefix='mapping:'+id+'@'+version+':';
    const grant=this.db.prepare(`SELECT id FROM governance_acl_grants WHERE user_id=? AND action='APPROVE' AND business_duty='SAFETY_REVIEWER'
      AND resource_type='FIELD_SEMANTIC' AND resource_id IN (?,?) AND process_code=? AND site_code IS NULL AND plant_code IS NULL
      AND batch_id IS NULL AND revoked_at IS NULL ORDER BY (resource_id=?) DESC,id LIMIT 1`);
    const ids=new Set<string>();
    for(const resource of this.resources(id,version,fields)){
      const g=grant.get(actor.id,resource,prefix+'*',process,resource) as {id:string}|undefined;
      if(!g)return null;
      ids.add(g.id);
    }
    return {mode,kind:'EXPLICIT_SCOPED_REVIEW',grants:[...ids].sort()};
  }
  private access(row:Row){this.session.process(row.process_code);
    const d=DraftSchema.parse(JSON.parse(row.draft_json));if(d.entry==='RECEIPT')this.session.receipt(d.batch_id);
    if(d.entry==='EXCEPTION'){const e=new MappingExceptionRepository(this.db).get(d.exception_id);if(!e||e.process_code!==row.process_code)fail('R59_SCOPE','例外范围不可用');if(e.import_batch_id!=null)this.session.receipt(e.import_batch_id);}
    return d;
  }
  private actions(actor:Actor,row:Row,valid=true):MappingActions{
    const pending=row.status==='PENDING',authorized=pending&&!!this.authority(actor,row.proposer_id,row.profile_id,row.profile_version,row.process_code,JSON.parse(row.fields_json));
    return {propose:false,approve:authorized&&valid,reject:authorized,withdraw:pending&&actor.id===row.proposer_id};
  }
  private view(row:Row,actor:Actor,valid=true):MappingProposal{
    return {proposal_id:row.proposal_id,entry:row.entry,status:row.status,reason:row.reason,proposer_name:row.proposer_name,created_at:row.created_at,decision_reason:row.decision_reason,
      preview_hash:row.preview_hash,mapping_revision:row.mapping_revision,rebind_job_id:row.rebind_job_id,actions:this.actions(actor,row,valid),stale:!valid,
      approval_resource_ids:this.resources(row.profile_id,row.profile_version,JSON.parse(row.fields_json))};
  }
  private row(id:string){const row=this.db.prepare('SELECT * FROM mapping_change_proposals WHERE proposal_id=?').get(id) as Row|undefined;if(!row)fail('R59_NOT_FOUND','未找到可访问的提议');this.access(row);return row;}
  preview(raw:unknown):MappingPreview{return this.db.transaction(()=>{this.actor(); const {draft}=PreviewInput.parse(raw),plan=this.plan(draft);
    return {...plan.preview,approval_resource_ids:this.resources(plan.profile.profile_id,plan.profile.version,plan.fields),actions:{propose:true,approve:false,reject:false,withdraw:false}};})();}
  propose(raw:unknown):MappingProposal{
    const data=SubmitInput.parse(raw);return this.db.transaction(()=>{
      const actor=this.actor(), prior=this.db.prepare('SELECT * FROM mapping_change_proposals WHERE proposer_id=? AND request_id=?').get(actor.id,data.request_id) as Row|undefined;
      if(prior){this.access(prior);if(prior.preview_hash!==data.preview_hash||prior.draft_json!==stableMappingJson(data.draft)||prior.reason!==data.reason)fail('R59_REQUEST_CONFLICT','请求编号已用于另一份内容');return this.view(prior,actor);}
      const plan=this.plan(data.draft);if(plan.preview.preview_hash!==data.preview_hash)fail('R59_STALE','更正内容、运行档位或影响范围变化，请重新预览');
      const id=randomUUID(),now=new Date().toISOString();
      this.db.prepare(`INSERT INTO mapping_change_proposals(proposal_id,request_id,entry,profile_id,profile_version,process_code,base_revision,proposer_id,proposer_name,draft_json,fields_json,preview_hash,reason,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,data.request_id,data.draft.entry,plan.profile.profile_id,plan.profile.version,plan.profile.process_code,plan.profile.current_mapping_revision,actor.id,actor.name,stableMappingJson(data.draft),JSON.stringify(plan.fields),data.preview_hash,data.reason,now);
      this.audit('MAPPING_CHANGE_PROPOSED',id,actor,{entry:data.draft.entry,hash:data.preview_hash,base:plan.profile.current_mapping_revision,reason:data.reason,mode:plan.preview.mode});
      return this.view(this.row(id),actor);
    }).immediate();
  }
  sources(raw:unknown){SourcesInput.parse(raw);this.actor();
    const items=[];const rows=this.db.prepare("SELECT profile_id,version,current_mapping_revision,source_system_name,process_code FROM source_profiles WHERE status='approved' ORDER BY source_system_name,profile_id,version DESC").iterate() as Iterable<{profile_id:string;version:number;current_mapping_revision:number;source_system_name:string;process_code:string}>;
    for(const row of rows){try{this.session.process(row.process_code);}catch(e){if(accessDenied(e))continue;throw e;}items.push(row);}
    return {items};
  }
  source(raw:unknown){
    const data=SourceInput.parse(raw);this.actor();
    const row=this.db.prepare("SELECT process_code,current_mapping_revision FROM source_profiles WHERE profile_id=? AND version=? AND status='approved'").get(data.profile_id,data.version) as {process_code:string;current_mapping_revision:number}|undefined;
    if(!row)fail('R59_SCOPE','来源范围不可用');this.session.process(row.process_code);
    return {mappings:new MappingRevisionRepository(this.db).readMappings(data.profile_id,data.version,row.current_mapping_revision).map(({raw_tag_normalized:_,...m})=>m)};
  }
  list(raw:unknown){const {before,limit,cursor}=WorklistInput.parse(raw);
    const actor=this.actor(),items:MappingProposal[]=[]; // Keyset over authorized results; another plant's pending rows cannot starve this worklist.
    const rows=this.db.prepare(`SELECT * FROM mapping_change_proposals WHERE (? IS NULL OR created_at<? OR (created_at=? AND proposal_id<?)) ORDER BY created_at DESC,proposal_id DESC`).iterate(before??null,before??null,before??null,cursor??'') as Iterable<Row>;
    for(const row of rows){try{this.access(row);}catch(e){if(accessDenied(e))continue;throw e;}items.push(this.view(row,actor));if(items.length>=limit)break;}
    return {items};
  }
  get(raw:unknown){return this.db.transaction(()=>{const actor=this.actor(),row=this.row(Query.parse(raw).proposal_id),proposal=this.view(row,actor);
    if(row.status!=='PENDING')return {proposal,preview:null};
    try{
      const plan=this.plan(this.access(row));if(plan.preview.preview_hash!==row.preview_hash)return {proposal:this.view(row,actor,false),preview:null};
      return {proposal,preview:{...plan.preview,actions:proposal.actions,approval_resource_ids:proposal.approval_resource_ids}};
    }catch(e){if(!stalePlan(e))throw e;return {proposal:this.view(row,actor,false),preview:null};}
  })();}
  decide(raw:unknown,token?:string,afterEnqueue?:()=>void):MappingProposal{
    const d=DecisionInput.parse(raw);let newlyQueued=false;
    const result=this.db.transaction(()=>{
      const actor=this.actor(),row=this.row(d.proposal_id),draft=this.access(row);
      if(row.preview_hash!==d.preview_hash)fail('R59_STALE','不是这份提议的影响预览');
      const status=d.decision==='APPROVE'?'APPROVED':d.decision==='REJECT'?'REJECTED':'WITHDRAWN';
      if(row.status!=='PENDING'){
        // A repeated identical decision is a read-only receipt, never a second publication.
        if(row.status===status&&row.decider_id===actor.id&&row.decision_reason===d.reason)return this.view(row,actor);
        fail('R59_TERMINAL','这份提议已有结论');
      }
      const auth=d.decision==='WITHDRAW'?(row.proposer_id===actor.id?{mode:this.session.mode(),kind:'AUTHOR_WITHDRAWAL',grants:[]}:null):
        this.authority(actor,row.proposer_id,row.profile_id,row.profile_version,row.process_code,JSON.parse(row.fields_json));
      if(!auth)fail('R59_DENIED','没有此来源版本及全部受影响字段的显式审批授权，或不是本人撤回');
      if(d.decision!=='WITHDRAW')this.session.stepUp(token||'');
      let revision:number|null=null,job:string|null=null;
      if(d.decision==='APPROVE'){
        const plan=this.plan(draft);
        if(plan.preview.preview_hash!==d.preview_hash||stableMappingJson(plan.fields)!==stableMappingJson(JSON.parse(row.fields_json)))fail('R59_STALE','来源、目标、单位、授权档位或历史影响已变化，请重新提议');
        const sourceActor={userId:actor.id,operatorName:actor.name};
        const out=this.profiles.publishMappingRevision({idempotency_key:'r59.'+row.proposal_id,profile_id:row.profile_id,profile_version:row.profile_version,process_code:row.process_code,expected_mapping_revision:row.base_revision,mappings:plan.rows,
          governance:{change_summary:row.reason,approval_reason:d.reason,expected_impact_scope_sha256:plan.scopeHash}},sourceActor,
          {forceNewRevision:plan.forced,beforeEnqueue:plan.beforeEnqueue?(r)=>plan.beforeEnqueue!(r,sourceActor):undefined});
        revision=out.mapping_revision;job=out.rebind_job_id??null;
        if(draft.entry==='EXCEPTION')new MappingExceptionRepository(this.db).finish({exception_id:draft.exception_id,expected_row_revision:draft.expected_row_revision,status:'RESOLVED',resolution_note:d.reason,published_mapping_revision:revision,updated_at:new Date().toISOString()});
      }
      const changed=this.db.prepare(`UPDATE mapping_change_proposals SET status=?,decided_at=?,decider_id=?,decider_name=?,decision_reason=?,authority_json=?,mapping_revision=?,rebind_job_id=? WHERE proposal_id=? AND status='PENDING'`)
        .run(status,new Date().toISOString(),actor.id,actor.name,d.reason,JSON.stringify(auth),revision,job,row.proposal_id);
      if(changed.changes!==1)fail('R59_CONFLICT','提议已被其他操作处理');
      newlyQueued=status==='APPROVED'&&job!==null;
      this.audit('MAPPING_CHANGE_'+status,row.proposal_id,actor,{proposer_id:row.proposer_id,decider_id:actor.id,reason:d.reason,authority:auth,preview_hash:row.preview_hash,revision,job_id:job});
      return this.view(this.row(row.proposal_id),actor);
    }).immediate();
    if(newlyQueued)afterEnqueue?.(); // Never wake a job for a replay or a rolled-back decision.
    return result;
  }
}
