import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk, type IpcResult } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { parseIpcInput } from '../ipc-policy';
import { auditRepository } from '../../repositories/audit-repository';
import { plantCalendarService, type PlantCalendarInput } from '../../services/plant-calendar-service';
import { z } from 'zod';

const CalendarInputSchema = z.object({
  process_code: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(128),
  production_day_start: z.string().trim().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  timezone: z.string().trim().max(64).nullable().optional(),
  shifts: z.array(z.object({ name: z.string().trim().min(1).max(64), start: z.string().trim().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/), end: z.string().trim().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional() })).max(12).optional(),
  maintenance_windows: z.array(z.object({ start: z.string().trim().min(1).max(64), end: z.string().trim().min(1).max(64), reason: z.string().trim().max(256).optional() })).max(500).optional(),
  cycle_basis: z.enum(['cycle_start', 'production_day']).nullable().optional(),
  effective_from: z.string().trim().min(1).max(64).nullable().optional(),
  effective_to: z.string().trim().min(1).max(64).nullable().optional(),
  status: z.enum(['active', 'inactive']).optional(),
});
const CoordinateSchema = z.object({
  processCode: z.string().trim().min(1).max(64),
  at: z.string().trim().min(1).max(64),
  cycle: z.object({ started_at: z.string().trim().min(1).max(64), ended_at: z.string().trim().min(1).max(64).nullable() }).optional(),
});

export function registerPlantCalendarHandlers(ctx: IpcContext): void {
  const operator = () => { try { return ctx.currentUser().username; } catch { return '系统'; } };
  const requireEdit = (token?: string): IpcResult<never> | null => { try { capabilityManager.verify(token || '', 'graph.edit', { reusable: true }); return null; } catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); } };
  ipcMain.handle('plantCalendar:list', async (_e, input?: unknown) => { const parsed = parseIpcInput(z.string().trim().min(1).max(64).optional(), input); if (!parsed.ok) return parsed.result; try { return ipcOk(plantCalendarService.list(parsed.data)); } catch (e) { return ipcErr('QUERY_FAILED', (e as Error).message); } });
  ipcMain.handle('plantCalendar:get', async (_e, input: unknown) => { const parsed = parseIpcInput(z.string().trim().min(1).max(128), input); if (!parsed.ok) return parsed.result; const x = plantCalendarService.get(parsed.data); return x ? ipcOk(x) : ipcErr('NOT_FOUND', '工厂日历不存在'); });
  ipcMain.handle('plantCalendar:upsert', async (_e, id: unknown, input: unknown, token?: string) => {
    const parsedId = parseIpcInput(z.string().trim().min(1).max(128).nullable(), id); if (!parsedId.ok) return parsedId.result;
    const parsedInput = parseIpcInput(CalendarInputSchema, input); if (!parsedInput.ok) return parsedInput.result;
    const parsedToken = parseIpcInput(z.string().trim().min(1).max(4096).optional(), token); if (!parsedToken.ok) return parsedToken.result;
    const auth = requireEdit(parsedToken.data); if (auth) return auth;
    try { const saved = plantCalendarService.upsert(parsedId.data, parsedInput.data as PlantCalendarInput); auditRepository.writeAuditLog({ action_code: 'PLANT_CALENDAR_UPSERTED', action_target_type: 'plant_calendar', action_target_uuid: saved.id, operator_name: operator(), detail_json: JSON.stringify({ process_code: saved.process_code, name: saved.name }) }); return ipcOk(saved); }
    catch (e) { return ipcErr('VALIDATION_FAILED', (e as Error).message); }
  });
  ipcMain.handle('plantCalendar:coordinate', async (_e, processCode: unknown, at: unknown, cycle?: unknown) => { const parsed = parseIpcInput(CoordinateSchema, { processCode, at, cycle }); if (!parsed.ok) return parsed.result; try { return ipcOk(plantCalendarService.coordinate(plantCalendarService.resolve(parsed.data.processCode, parsed.data.at), parsed.data.at, parsed.data.cycle)); } catch (e) { return ipcErr('COORDINATE_FAILED', (e as Error).message); } });
}
