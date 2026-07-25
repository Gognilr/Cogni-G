/**
 * V6.0 G2t：工厂时间语义。
 *
 * 数据库存的是配置；本服务是唯一的解释器。历史事件仍保存其原始 ISO 时间戳，
 * 生产日、班次和周期相对轴均在读取时确定性派生，避免为既有 operation_cycles
 * 追加会在日历修订后失真的冗余列。
 */
import { getDatabase } from '../main/database';

export interface ShiftRule { name: string; start: string; end?: string; }
export interface MaintenanceWindow { start: string; end: string; reason?: string; }
export interface PlantCalendarInput {
  process_code: string; name: string; production_day_start: string; timezone?: string | null;
  shifts?: ShiftRule[]; maintenance_windows?: MaintenanceWindow[]; cycle_basis?: string | null;
  effective_from?: string | null; effective_to?: string | null; status?: string;
}
export interface PlantCalendar extends Omit<PlantCalendarInput, 'shifts' | 'maintenance_windows'> {
  id: string; shifts: ShiftRule[]; maintenance_windows: MaintenanceWindow[];
  created_at: string; updated_at: string;
}

const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const CYCLE_BASES = new Set(['cycle_start', 'production_day']);

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
}
function normalizeTime(value: unknown, label: string): string {
  if (typeof value !== 'string' || !TIME_RE.test(value)) throw new Error(`${label} 必须为 HH:mm`);
  return value;
}
function validInstant(value: string, label: string): number {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new Error(`${label} 必须为有效 ISO 时间`);
  return ms;
}
function timezoneOk(timezone: string | null | undefined): boolean {
  if (!timezone) return true;
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(); return true; } catch { return false; }
}
function partsAt(ms: number, timezone: string): Record<string, string> {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms)).reduce<Record<string, string>>((out, p) => { if (p.type !== 'literal') out[p.type] = p.value; return out; }, {});
}
function wallMinute(ms: number, timezone: string): { date: string; minute: number } {
  const p = partsAt(ms, timezone);
  return { date: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}
function dateMinusOne(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1, d) - 86400000);
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}-${String(x.getUTCDate()).padStart(2, '0')}`;
}
function asCalendar(row: Record<string, unknown>): PlantCalendar {
  return {
    id: String(row.id), process_code: String(row.process_code), name: String(row.name),
    production_day_start: String(row.production_day_start), timezone: row.timezone as string | null,
    shifts: parseJson<ShiftRule[]>(row.shift_pattern_json as string | null, []),
    maintenance_windows: parseJson<MaintenanceWindow[]>(row.maintenance_windows_json as string | null, []),
    cycle_basis: row.cycle_basis as string | null, effective_from: row.effective_from as string | null,
    effective_to: row.effective_to as string | null, status: String(row.status),
    created_at: String(row.created_at), updated_at: String(row.updated_at),
  };
}

export function validatePlantCalendar(input: PlantCalendarInput): Required<Pick<PlantCalendarInput, 'process_code' | 'name' | 'production_day_start' | 'status'>> & PlantCalendarInput {
  if (!input || typeof input.process_code !== 'string' || !input.process_code.trim()) throw new Error('process_code 不能为空');
  if (typeof input.name !== 'string' || !input.name.trim()) throw new Error('日历名称不能为空');
  normalizeTime(input.production_day_start, '生产日边界');
  if (!timezoneOk(input.timezone)) throw new Error('时区无效（请使用 IANA 时区，如 Asia/Shanghai）');
  if (input.cycle_basis && !CYCLE_BASES.has(input.cycle_basis)) throw new Error('周期坐标基准仅支持 cycle_start 或 production_day');
  if (input.status && !['active', 'inactive'].includes(input.status)) throw new Error('日历状态仅支持 active 或 inactive');
  const shifts = input.shifts ?? [];
  const names = new Set<string>();
  for (const shift of shifts) {
    if (!shift || typeof shift.name !== 'string' || !shift.name.trim()) throw new Error('班次名称不能为空');
    if (names.has(shift.name.trim())) throw new Error(`班次名称重复：${shift.name}`);
    names.add(shift.name.trim()); normalizeTime(shift.start, `班次「${shift.name}」开始时刻`);
    if (shift.end) normalizeTime(shift.end, `班次「${shift.name}」结束时刻`);
  }
  for (const window of input.maintenance_windows ?? []) {
    const start = validInstant(window.start, '检修开始时间'); const end = validInstant(window.end, '检修结束时间');
    if (end <= start) throw new Error('检修结束时间必须晚于开始时间');
  }
  if (input.effective_from) validInstant(input.effective_from, '生效开始时间');
  if (input.effective_to) validInstant(input.effective_to, '生效结束时间');
  if (input.effective_from && input.effective_to && Date.parse(input.effective_to) <= Date.parse(input.effective_from)) throw new Error('失效时间必须晚于生效时间');
  return { ...input, process_code: input.process_code.trim(), name: input.name.trim(), status: input.status ?? 'active' };
}

class PlantCalendarService {
  list(processCode?: string): PlantCalendar[] {
    const db = getDatabase();
    const rows = processCode
      ? db.prepare('SELECT * FROM plant_calendars WHERE process_code=? ORDER BY effective_from DESC, updated_at DESC').all(processCode)
      : db.prepare('SELECT * FROM plant_calendars ORDER BY process_code, effective_from DESC, updated_at DESC').all();
    return (rows as Record<string, unknown>[]).map(asCalendar);
  }
  get(id: string): PlantCalendar | null {
    const row = getDatabase().prepare('SELECT * FROM plant_calendars WHERE id=?').get(id) as Record<string, unknown> | undefined;
    return row ? asCalendar(row) : null;
  }
  upsert(id: string | null | undefined, raw: PlantCalendarInput): PlantCalendar {
    const input = validatePlantCalendar(raw); const now = new Date().toISOString(); const calendarId = id || `cal-${crypto.randomUUID()}`;
    const db = getDatabase();
    db.prepare(`INSERT INTO plant_calendars (id,process_code,name,production_day_start,timezone,shift_pattern_json,maintenance_windows_json,cycle_basis,effective_from,effective_to,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET process_code=excluded.process_code,name=excluded.name,production_day_start=excluded.production_day_start,timezone=excluded.timezone,shift_pattern_json=excluded.shift_pattern_json,maintenance_windows_json=excluded.maintenance_windows_json,cycle_basis=excluded.cycle_basis,effective_from=excluded.effective_from,effective_to=excluded.effective_to,status=excluded.status,updated_at=excluded.updated_at`).run(
      calendarId, input.process_code, input.name, input.production_day_start, input.timezone ?? null,
      JSON.stringify(input.shifts ?? []), JSON.stringify(input.maintenance_windows ?? []), input.cycle_basis ?? 'cycle_start',
      input.effective_from ?? null, input.effective_to ?? null, input.status, now, now);
    return this.get(calendarId)!;
  }
  resolve(processCode: string, at: string): PlantCalendar | null {
    const ms = validInstant(at, '时间坐标');
    return this.list(processCode).find(c => c.status === 'active'
      && (!c.effective_from || Date.parse(c.effective_from) <= ms)
      && (!c.effective_to || ms < Date.parse(c.effective_to))) ?? null;
  }
  coordinate(calendar: PlantCalendar | null, at: string, cycle?: { started_at: string; ended_at: string | null }): Record<string, unknown> {
    const atMs = validInstant(at, '时间坐标');
    if (!calendar) return { timestamp: at, calendar_configured: false };
    const timezone = calendar.timezone || 'UTC'; const wall = wallMinute(atMs, timezone);
    const [h, m] = calendar.production_day_start.split(':').map(Number); const boundary = h * 60 + m;
    const productionDay = wall.minute < boundary ? dateMinusOne(wall.date) : wall.date;
    const shifts = [...calendar.shifts].sort((a, b) => a.start.localeCompare(b.start));
    let shift: string | null = null;
    if (shifts.length) {
      const current = `${String(Math.floor(wall.minute / 60)).padStart(2, '0')}:${String(wall.minute % 60).padStart(2, '0')}`;
      for (let i = 0; i < shifts.length; i++) if (current >= shifts[i].start && (i === shifts.length - 1 || current < shifts[i + 1].start)) { shift = shifts[i].name; break; }
      shift = shift ?? shifts[shifts.length - 1].name;
    }
    const maintenance = calendar.maintenance_windows.some(w => atMs >= Date.parse(w.start) && atMs < Date.parse(w.end));
    // 生产日相对轴以本地墙钟表达，专门服务跨午夜批次对齐；cycle_relative_hours 则是
    // 模型可直接消费的最终坐标，按日历选择的 basis 取值。
    const productionDayElapsedHours = ((wall.minute - boundary + 1440) % 1440) / 60;
    const out: Record<string, unknown> = { timestamp: at, calendar_configured: true, calendar_id: calendar.id, production_day: productionDay, timezone, shift, in_maintenance: maintenance, cycle_basis: calendar.cycle_basis || 'cycle_start', production_day_elapsed_hours: productionDayElapsedHours };
    if (cycle) {
      const start = validInstant(cycle.started_at, '周期开始时间'); const end = cycle.ended_at ? validInstant(cycle.ended_at, '周期结束时间') : null;
      out.cycle_started_at = cycle.started_at; out.cycle_elapsed_hours = (atMs - start) / 3600000;
      out.cycle_status = end != null && atMs >= end ? 'ended' : (atMs < start ? 'not_started' : 'in_progress');
      if (end != null && end > start) out.cycle_progress = (atMs - start) / (end - start);
      out.cycle_relative_hours = (calendar.cycle_basis === 'production_day') ? productionDayElapsedHours : out.cycle_elapsed_hours;
    }
    return out;
  }
}
export const plantCalendarService = new PlantCalendarService();
