import { ipcMain } from 'electron';
import { ZodError } from 'zod';
import type { IpcContext } from '../ipc-context';
import { getDatabase } from '../database';
import { ipcErr, ipcOk } from '../ipc-result';
import { capabilityManager, securityProfileForAuthorization } from '../ipc-capabilities';
import { kickRebindJobs } from '../rebind-scheduler';
import { auditRepository } from '../../repositories/audit-repository';
import { MappingRevisionRepository } from '../../repositories/mapping-revision-repository';
import { SourceProfileService } from '../../services/source-profile-service';
import { MappingChangeGovernance,accessDenied } from '../../services/mapping-change-governance';
import { assertHistorianProcessScope,assertHistorianImportBatch } from '../../services/historian-receipt-access';
export function registerMappingChangeHandlers(ctx:IpcContext){
  const service=()=>{
    ctx.requireAuth();
    const db=getDatabase(),audit=(code:string,id:string,actor:{name:string},detail:Record<string,unknown>)=>{
      auditRepository.writeAuditLog({action_code:code,action_target_type:'mapping_change_proposal',action_target_uuid:id,operator_name:actor.name,detail_json:JSON.stringify(detail)},db);
    };
    const profiles=new SourceProfileService(db,{write(e){auditRepository.writeAuditLog({action_code:e.actionCode,action_target_type:e.targetType,action_target_uuid:e.targetId,operator_name:e.actor.operatorName,detail_json:JSON.stringify(e.detail)},db);}},new MappingRevisionRepository(db));
    // Rehydrate the role for every authority decision; a signed-in but demoted session is not an admin.
    const current=()=>{const user=ctx.currentUser(),r=db.prepare("SELECT role FROM users WHERE id=? AND is_active=1 AND account_kind<>'system'").get(user.id) as {role:'admin'|'operator'}|undefined;
      if(!r)throw Object.assign(Error('账号已停用或不允许交互操作'),{errorCode:'R59_DENIED'});return {...user,role:r.role};};
    return new MappingChangeGovernance(db,profiles,{
      actor:()=>{const u=current();return {id:u.id,name:u.display_name||u.username};},mode:securityProfileForAuthorization,
      process:p=>assertHistorianProcessScope(db,current(),p),receipt:id=>assertHistorianImportBatch(db,current(),id),
      task:id=>{try{ctx.assertEntityAccess('task',id,'read');return true;}catch(e){if(accessDenied(e))return false;throw e;}},
      stepUp:token=>capabilityManager.consume(token,'mapping.change.approve'),
    },audit);
  };
  const handle=(work:()=>unknown)=>{try{return ipcOk(work());}catch(e){
    return ipcErr(e instanceof ZodError?'R59_INPUT':String((e as {errorCode?:string;code?:string})?.errorCode||(e as {code?:string})?.code||'R59_FAILED'),e instanceof ZodError?'映射变更输入格式错误':(e as Error).message);
  }};
  ipcMain.handle('mappingChange:sources',(_e,raw:unknown)=>handle(()=>service().sources(raw)));
  ipcMain.handle('mappingChange:source',(_e,raw:unknown)=>handle(()=>service().source(raw)));
  ipcMain.handle('mappingChange:preview',(_e,raw:unknown)=>handle(()=>service().preview(raw)));
  ipcMain.handle('mappingChange:propose',(_e,raw:unknown)=>handle(()=>service().propose(raw)));
  ipcMain.handle('mappingChange:get',(_e,raw:unknown)=>handle(()=>service().get(raw)));
  ipcMain.handle('mappingChange:list',(_e,raw:unknown)=>handle(()=>service().list(raw)));
  ipcMain.handle('mappingChange:decide',(_e,raw:unknown,token?:string)=>handle(()=>{
    const result=service().decide(raw,token);
    if(result.status==='APPROVED'&&result.rebind_job_id)kickRebindJobs(); // after commit, idempotent worker
    return result;
  }));
}
