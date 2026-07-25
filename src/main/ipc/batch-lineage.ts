import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { auditRepository } from '../../repositories/audit-repository';
import { batchLineageService } from '../../services/batch-lineage-service';

const Id = z.string().trim().min(1).max(128);
const Confirm = z.object({ batch_id: Id, process_window_id: Id, material_lot_ids: z.array(Id).min(1).max(200), lab_lineage_ids: z.array(Id).max(500).optional(), product_batch_id: Id.nullable().optional(), confidence: z.number().finite().min(0).max(1), note: z.string().trim().max(1000).nullable().optional() });
export function registerBatchLineageHandlers(ctx: IpcContext): void {
  const operator = () => { try { return ctx.currentUser().username; } catch { return '系统'; } };
  const editable = (token: unknown) => { const p = parseIpcInput(Id, token); if (!p.ok) return p.result; try { capabilityManager.verify(p.data, 'graph.edit', { reusable: true }); return null; } catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); } };
  ipcMain.handle('batchLineage:list', (_e, processCode?: unknown) => { const p = parseIpcInput(z.string().trim().min(1).max(64).optional(), processCode); return !p.ok ? p.result : ipcOk(batchLineageService.list(p.data)); });
  ipcMain.handle('batchLineage:card', (_e, batchId: unknown) => { const p = parseIpcInput(Id, batchId); if (!p.ok) return p.result; const card = batchLineageService.card(p.data); return card ? ipcOk(card) : ipcErr('NOT_FOUND', '生产批次不存在'); });
  ipcMain.handle('batchLineage:confirm', (_e, input: unknown, token: unknown) => { const p = parseIpcInput(Confirm, input); if (!p.ok) return p.result; const auth = editable(token); if (auth) return auth; try { const card = batchLineageService.confirm(p.data, operator()); auditRepository.writeAuditLog({ action_code: 'PRODUCTION_BATCH_CONFIRMED', action_target_type: 'production_batch', action_target_uuid: p.data.batch_id, operator_name: operator(), detail_json: JSON.stringify({ process_window_id: p.data.process_window_id, material_lot_ids: p.data.material_lot_ids, lab_lineage_ids: p.data.lab_lineage_ids || [], product_batch_id: p.data.product_batch_id || null, confidence: p.data.confidence, note: p.data.note || null }) }); return ipcOk(card); } catch (e) { return ipcErr('BATCH_CONFIRM_FAILED', (e as Error).message); } });
  ipcMain.handle('batchLineage:bindQualityEvents', (_e, batchId: unknown, eventIds: unknown, token: unknown) => { const p = parseIpcInput(z.object({ batchId: Id, eventIds: z.array(Id).min(1).max(500) }), { batchId, eventIds }); if (!p.ok) return p.result; const auth = editable(token); if (auth) return auth; try { const result = batchLineageService.bindQualityEvents(p.data.batchId, p.data.eventIds); auditRepository.writeAuditLog({ action_code: 'BATCH_QUALITY_EVENTS_BOUND', action_target_type: 'production_batch', action_target_uuid: p.data.batchId, operator_name: operator(), detail_json: JSON.stringify({ event_ids: p.data.eventIds, bound: result.bound }) }); return ipcOk(result); } catch (e) { return ipcErr('BATCH_QUALITY_BIND_FAILED', (e as Error).message); } });
}
