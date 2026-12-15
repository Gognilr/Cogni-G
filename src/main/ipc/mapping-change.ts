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
import { canProjectTaskName } from '../entity-access-guard';
import { MappingChangeGovernance, SourcesInput, SourceInput, PreviewInput, SubmitInput, Query, WorklistInput, DecisionInput } from '../../services/mapping-change-governance';
import { parseIpcInput } from '../ipc-policy';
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
      task:id=>canProjectTaskName(current(),id),
      stepUp:token=>capabilityManager.consume(token,'mapping.change.approve'),
    },audit);
  };
  const failure=(e:unknown)=>ipcErr(e instanceof ZodError?'R59_INPUT':String((e as {errorCode?:string;code?:string})?.errorCode||(e as {code?:string})?.code||'R59_FAILED'),e instanceof ZodError?'映射变更输入格式错误':(e as Error).message);
  ipcMain.handle('mappingChange:sources', (_event, raw: unknown) => {
    const parsed = parseIpcInput(SourcesInput, raw);
    if (!parsed.ok) return ipcErr('R59_INPUT', '映射变更输入格式错误');
    try { return ipcOk(service().sources(parsed.data)); }
    catch (error) { return failure(error); }
  });
  ipcMain.handle('mappingChange:source', (_event, raw: unknown) => {
    const parsed = parseIpcInput(SourceInput, raw);
    if (!parsed.ok) return ipcErr('R59_INPUT', '映射变更输入格式错误');
    try { return ipcOk(service().source(parsed.data)); }
    catch (error) { return failure(error); }
  });
  ipcMain.handle('mappingChange:preview', (_event, raw: unknown) => {
    const parsed = parseIpcInput(PreviewInput, raw);
    if (!parsed.ok) return ipcErr('R59_INPUT', '映射变更输入格式错误');
    try { return ipcOk(service().preview(parsed.data)); }
    catch (error) { return failure(error); }
  });
  ipcMain.handle('mappingChange:propose', (_event, raw: unknown) => {
    const parsed = parseIpcInput(SubmitInput, raw);
    if (!parsed.ok) return ipcErr('R59_INPUT', '映射变更输入格式错误');
    try { return ipcOk(service().propose(parsed.data)); }
    catch (error) { return failure(error); }
  });
  ipcMain.handle('mappingChange:get', (_event, raw: unknown) => {
    const parsed = parseIpcInput(Query, raw);
    if (!parsed.ok) return ipcErr('R59_INPUT', '映射变更输入格式错误');
    try { return ipcOk(service().get(parsed.data)); }
    catch (error) { return failure(error); }
  });
  ipcMain.handle('mappingChange:list', (_event, raw: unknown) => {
    const parsed = parseIpcInput(WorklistInput, raw);
    if (!parsed.ok) return ipcErr('R59_INPUT', '映射变更输入格式错误');
    try { return ipcOk(service().list(parsed.data)); }
    catch (error) { return failure(error); }
  });
  ipcMain.handle('mappingChange:decide', (_event, raw: unknown, token?: string) => {
    const parsed = parseIpcInput(DecisionInput, raw);
    if (!parsed.ok) return ipcErr('R59_INPUT', '映射变更输入格式错误');
    try { return ipcOk(service().decide(parsed.data, token, kickRebindJobs)); }
    catch (error) { return failure(error); }
  });
}
