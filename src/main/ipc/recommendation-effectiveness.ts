import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { recommendationEffectivenessService } from '../../services/recommendation-effectiveness-service';
const ReadingChoice=z.object({reading_key:z.string().min(1).max(512),receipt_id:z.number().int().positive()}).strict();
const Write=z.object({recommendation_id:z.number().int().positive(),executed_value:z.number().finite().nullable().optional(),observed_value:z.number().finite().nullable().optional(),execution_source:ReadingChoice.nullable().optional(),observation_source:ReadingChoice.nullable().optional(),side_effects:z.array(z.string().trim().min(1).max(500)).max(20).optional(),capabilityToken:z.string().trim().min(1)}).strict();
export function registerRecommendationEffectivenessHandlers(ctx:IpcContext){
 const actor=()=>ctx.actor().name; const auth=(token:string)=>{try{capabilityManager.verify(token,'recommendation.effectiveness.edit',{reusable:true});return null;}catch(e){return ipcErr('CAPABILITY_REQUIRED',(e as Error).message);}};
 ipcMain.handle('recommendationEffectiveness:upsert',(_e,raw:unknown)=>{const p=parseIpcInput(Write,raw);if(!p.ok)return p.result;try{ctx.requireAuth();ctx.assertEntityAccess('recommendation',p.data.recommendation_id,'write');}catch(e){return ipcErr('UNAUTHORIZED',(e as Error).message);}const a=auth(p.data.capabilityToken);if(a)return a;try{const {capabilityToken:_,...v}=p.data;return ipcOk(recommendationEffectivenessService.upsert(v,actor(),ctx.currentUser()!.id));}catch(e){return ipcErr('EFFECTIVENESS_RECORD_FAILED',(e as Error).message);}});
 ipcMain.handle('recommendationEffectiveness:list',(_e,raw:unknown)=>{const p=parseIpcInput(z.object({task_id:z.number().int().positive()}),raw);if(!p.ok)return p.result;try{ctx.requireAuth();ctx.assertEntityAccess('task',p.data.task_id,'read');return ipcOk(recommendationEffectivenessService.list(p.data.task_id));}catch(e){return ipcErr('EFFECTIVENESS_READ_FAILED',(e as Error).message);}});
 ipcMain.handle('recommendationEffectiveness:prefillImported',(_e,raw:unknown)=>{const p=parseIpcInput(z.object({task_id:z.number().int().positive()}),raw);if(!p.ok)return p.result;try{ctx.requireAuth();ctx.assertEntityAccess('task',p.data.task_id,'read');return ipcOk(recommendationEffectivenessService.prefillImportedValues(p.data.task_id,ctx.currentUser()!.id));}catch(e){return ipcErr('EFFECTIVENESS_PREFILL_FAILED',(e as Error).message);}});
}
