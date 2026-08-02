import { makeLogger } from '../logger';
const log = makeLogger('IPC/Cycles');
/**
 * P0-A3：操作周期维度 IPC（cycle:* 命名空间）
 *
 * 鉴权：写操作复用 graph.edit Capability Token（reusable + 8h 会话级，与工艺组态
 * 中心同语义——周期管理是图谱设备的附属操作，前端在工艺组态页验证一次即复用）。
 * 读操作免 token。
 *
 * 审计：cycle:start / cycle:delete / cycle:resetHealthBaseline 写 audit_logs。
 */
import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { cycleRepository } from '../../repositories/cycle-repository';
import { graphRepository } from '../../repositories/graph-repository';
import { CYCLE_TYPES } from '../../services/equipment-health';
import { equipmentHealthService } from '../../services/equipment-health-service';
import { MAINTENANCE_QUALITY_STATUSES, type EquipmentHealthEvidenceInput } from '../../shared/contracts/equipment-health';
import { historianImportService } from '../../services/historian-import-service';
import { auditRepository } from '../../repositories/audit-repository';
import { getDatabase } from '../database';
import { ipcOk, ipcErr, type IpcResult } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { parseIpcInput } from '../ipc-policy';
import { z } from 'zod';

const HealthEvidenceSchema = z.object({
  evidence_id: z.string().trim().min(1).max(128).optional(),
  node_id: z.string().trim().min(1).max(128),
  cycle_id: z.number().int().nonnegative().nullable().optional(),
  process_code: z.string().trim().max(128).nullable().optional(),
  observed_at: z.string().trim().min(1).max(64),
  cumulative_throughput: z.number().finite().nonnegative().nullable().optional(),
  throughput_unit: z.string().trim().max(128).nullable().optional(),
  severe_exposure: z.record(z.number().finite()).optional(),
  startup_count: z.number().int().nonnegative().optional(),
  switch_count: z.number().int().nonnegative().optional(),
  regeneration_count: z.number().int().nonnegative().optional(),
  maintenance_quality: z.enum(MAINTENANCE_QUALITY_STATUSES).optional(),
  performance_decay: z.record(z.unknown()).optional(),
  uncertainty: z.record(z.unknown()).optional(),
  source: z.string().trim().min(1).max(256),
  source_record_id: z.string().trim().max(256).nullable().optional(),
  created_by: z.string().trim().max(256).nullable().optional(),
}).strict();

export function registerCycleHandlers(ctx: IpcContext): void {

  // 写操作鉴权（复用 graph.edit，reusable）
  function requireEdit(capabilityToken?: string): IpcResult<never> | null {
    try {
      capabilityManager.verify(capabilityToken || '', 'graph.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  // G0 行业包：周期类型不再写死焦化专属，改为读 cycle_type_defs 枚举表（由行业包提供）。
  // 表为空 / 查询失败时回退到内置 CYCLE_TYPES（equipment-health），保证向下兼容。
  function validCycleTypeCodes(): Set<string> {
    try {
      const rows = getDatabase().prepare('SELECT code FROM cycle_type_defs WHERE is_active = 1').all() as { code: string }[];
      if (rows.length) return new Set(rows.map(r => r.code));
    } catch { /* 表不存在/查询失败 → 回退 */ }
    return new Set<string>(CYCLE_TYPES as readonly string[]);
  }

  function operator(): string {
    try { return ctx.currentUser().username; } catch { return '系统'; }
  }

  // ── 读操作（免 token）──────────────────────────────────────────────────────

  ipcMain.handle('cycle:list', async (_e, nodeId: string) => {
    if (!nodeId || typeof nodeId !== 'string') return ipcErr('INVALID_PARAM', 'nodeId 不能为空');
    try {
      return ipcOk(cycleRepository.listByNode(nodeId));
    } catch (e) {
      return ipcErr('QUERY_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('cycle:listInProgress', async () => {
    try {
      return ipcOk(cycleRepository.listInProgress());
    } catch (e) {
      return ipcErr('QUERY_FAILED', (e as Error).message);
    }
  });

  // G0 行业包：列出可用周期类型枚举（cycle_type_defs，行业包提供；供前端下拉用）
  ipcMain.handle('cycle:listTypes', async () => {
    try {
      const rows = getDatabase().prepare(
        'SELECT code, label, applies_to_class, sort_order FROM cycle_type_defs WHERE is_active = 1 ORDER BY sort_order, code'
      ).all();
      return ipcOk(rows);
    } catch (e) {
      return ipcErr('QUERY_FAILED', (e as Error).message);
    }
  });

  // 任务关联周期的展示派生（特征契约同款 getCycleContext，供任务详情/编辑器展示）
  ipcMain.handle('cycle:getContext', async (_e, cycleId: number | null | undefined, cyclePhaseHours: number | null | undefined) => {
    try {
      return ipcOk(cycleRepository.getCycleContext(cycleId, cyclePhaseHours));
    } catch (e) {
      return ipcErr('QUERY_FAILED', (e as Error).message);
    }
  });

  // G2t：周期不再只是起止时间记录；按其节点工艺的日历派生生产日、班次、检修和相对轴。
  ipcMain.handle('cycle:getTimeCoordinate', async (_e, cycleId: number, at?: string) => {
    const parsedCycleId = parseIpcInput(z.number().int().positive(), cycleId); if (!parsedCycleId.ok) return parsedCycleId.result;
    const parsedAt = parseIpcInput(z.string().trim().min(1).max(64).optional(), at); if (!parsedAt.ok) return parsedAt.result;
    try {
      const coordinate = cycleRepository.getTimeCoordinate(parsedCycleId.data, parsedAt.data);
      return coordinate ? ipcOk(coordinate) : ipcErr('NOT_FOUND', '周期不存在');
    } catch (e) {
      return ipcErr('COORDINATE_FAILED', (e as Error).message);
    }
  });

  // ── 写操作（graph.edit token）─────────────────────────────────────────────

  ipcMain.handle('cycle:start', async (_e, params: {
    node_id: string; cycle_type: string; started_at?: string; notes?: string | null;
  }, capabilityToken?: string) => {
    const authErr = requireEdit(capabilityToken);
    if (authErr) return authErr;
    if (!params?.node_id || typeof params.node_id !== 'string') return ipcErr('INVALID_PARAM', 'node_id 不能为空');
    if (!validCycleTypeCodes().has(params.cycle_type)) return ipcErr('INVALID_PARAM', `非法周期类型：${params.cycle_type}`);
    // 节点必须存在（活跃）
    if (!graphRepository.getNode(params.node_id)) return ipcErr('NOT_FOUND', '关联节点不存在或已删除');
    try {
      const cycle = cycleRepository.startCycle({
        node_id: params.node_id,
        cycle_type: params.cycle_type,
        started_at: params.started_at,
        notes: params.notes ?? null,
        created_by: operator(),
      });
      auditRepository.writeAuditLog({
        action_code: 'CYCLE_STARTED',
        action_target_type: 'operation_cycle',
        action_target_id: cycle.cycle_id,
        operator_name: operator(),
        detail_json: JSON.stringify({ node_id: cycle.node_id, cycle_type: cycle.cycle_type, cycle_no: cycle.cycle_no }),
      });
      return ipcOk(cycle);
    } catch (e) {
      return ipcErr('START_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('cycle:end', async (_e, cycleId: number, endedAt?: string, capabilityToken?: string) => {
    const authErr = requireEdit(capabilityToken);
    if (authErr) return authErr;
    if (typeof cycleId !== 'number') return ipcErr('INVALID_PARAM', 'cycleId 必须是数字');
    try {
      const ok = cycleRepository.endCycle(cycleId, endedAt);
      if (!ok) return ipcErr('NOT_FOUND', '周期不存在或已结束');
      // P0-D2：周期结束后计算轨迹特征（max/min/mean/rise_rate/integral），失败不阻断周期结束
      try {
        historianImportService.computeCycleFeatures(cycleId);
      } catch (e) {
        log.warn(`[cycle:end] computeCycleFeatures 失败（不阻断）: ${(e as Error).message}`);
      }
      return ipcOk(true);
    } catch (e) {
      return ipcErr('END_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('cycle:update', async (_e, cycleId: number, params: {
    cycle_type?: string; started_at?: string; ended_at?: string | null; notes?: string | null;
  }, capabilityToken?: string) => {
    const authErr = requireEdit(capabilityToken);
    if (authErr) return authErr;
    if (typeof cycleId !== 'number') return ipcErr('INVALID_PARAM', 'cycleId 必须是数字');
    if (params?.cycle_type !== undefined && !validCycleTypeCodes().has(params.cycle_type)) {
      return ipcErr('INVALID_PARAM', `非法周期类型：${params.cycle_type}`);
    }
    try {
      const ok = cycleRepository.updateCycle(cycleId, params || {});
      return ok ? ipcOk(true) : ipcErr('NOT_FOUND', '周期不存在或无可更新字段');
    } catch (e) {
      return ipcErr('UPDATE_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('cycle:delete', async (_e, cycleId: number, capabilityToken?: string) => {
    const authErr = requireEdit(capabilityToken);
    if (authErr) return authErr;
    if (typeof cycleId !== 'number') return ipcErr('INVALID_PARAM', 'cycleId 必须是数字');
    try {
      const res = cycleRepository.deleteCycle(cycleId);
      if (!res.ok) {
        // 被任务引用 → 阻断式报错，列出引用任务编号（嵌入消息，前端直接展示）
        const ids = (res.blockedByTaskIds || []).map(id => '#' + id).join('、');
        return ipcErr('CYCLE_REFERENCED', `该周期被 ${res.blockedByTaskIds!.length} 个任务引用（${ids}），请先解除关联再删除`);
      }
      auditRepository.writeAuditLog({
        action_code: 'CYCLE_DELETED',
        action_target_type: 'operation_cycle',
        action_target_id: cycleId,
        operator_name: operator(),
      });
      return ipcOk(true);
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });

  // 重置节点设备健康基准（烧焦/检修完成后）
  ipcMain.handle('cycle:resetHealthBaseline', async (_e, params: {
    node_id: string; health_baseline_at?: string; cumulative_throughput?: number | null;
  }, capabilityToken?: string) => {
    const authErr = requireEdit(capabilityToken);
    if (authErr) return authErr;
    if (!params?.node_id || typeof params.node_id !== 'string') return ipcErr('INVALID_PARAM', 'node_id 不能为空');
    if (!graphRepository.getNode(params.node_id)) return ipcErr('NOT_FOUND', '节点不存在或已删除');
    const baselineAt = params.health_baseline_at || new Date().toISOString();
    try {
      const ok = graphRepository.setHealthBaseline(
        params.node_id, baselineAt,
        params.cumulative_throughput,
      );
      if (!ok) return ipcErr('UPDATE_FAILED', '健康基准更新失败');
      auditRepository.writeAuditLog({
        action_code: 'HEALTH_BASELINE_RESET',
        action_target_type: 'cp_graph_node',
        action_target_uuid: params.node_id,
        operator_name: operator(),
        detail_json: JSON.stringify({ health_baseline_at: baselineAt }),
      });
      return ipcOk(true);
    } catch (e) {
      return ipcErr('UPDATE_FAILED', (e as Error).message);
    }
  });

  /** I6：追加一条设备健康证据；正文不可更新/删除，修正由新 evidence_id 承载。 */
  ipcMain.handle('cycle:recordHealthEvidence', async (_e, params: unknown, capabilityToken?: string) => {
    const authErr = requireEdit(capabilityToken);
    if (authErr) return authErr;
    const parsed = parseIpcInput(HealthEvidenceSchema, params);
    if (!parsed.ok) return parsed.result;
    try {
      const row = equipmentHealthService.recordEvidence(parsed.data as EquipmentHealthEvidenceInput);
      auditRepository.writeAuditLog({
        action_code: 'EQUIPMENT_HEALTH_EVIDENCE_RECORDED',
        action_target_type: 'cp_graph_node',
        action_target_uuid: row.node_id,
        operator_name: operator(),
        detail_json: JSON.stringify({ evidence_id: row.evidence_id, cycle_id: row.cycle_id, evidence_sha256: row.evidence_sha256 }),
      });
      return ipcOk(row);
    } catch (e) {
      return ipcErr('HEALTH_EVIDENCE_FAILED', (e as Error).message);
    }
  });
}
