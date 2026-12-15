/**
 * cycle-repository.ts
 * P0-A3（核心能力提升方案）：操作周期数据访问层
 *
 * 职责：operation_cycles 表 CRUD —— 半连续过程（延迟焦化生焦周期等）的时间维实体。
 *
 * 关键不变量：
 *   - 同一节点同一 cycle_type 至多一个"进行中"（ended_at IS NULL）周期；
 *     startCycle 在事务内自动结束上一个同类型进行中周期（其 ended_at = 新周期 started_at）。
 *   - cycle_no 同节点内递增（取该节点 MAX(cycle_no)+1）。
 *   - deleteCycle 若被 analysis_tasks.cycle_id 引用则阻断，返回引用任务编号列表。
 *
 * 周期类型白名单见 services/equipment-health.ts（CYCLE_TYPES / isValidCycleType）。
 */
import { getDatabase } from '../main/database';
import type { CurrentUser } from '../main/ipc-context';
import { assertHistorianProcessScope } from '../services/historian-receipt-access';
import { EntityAccessError } from '../shared/entity-access-error';
import { isValidCycleType, getRunLengthDays } from '../services/equipment-health';
import { equipmentHealthService } from '../services/equipment-health-service';
import type { EquipmentHealthAssessment } from '../shared/contracts/equipment-health';
import { plantCalendarService } from '../services/plant-calendar-service';

export interface OperationCycle {
  cycle_id: number;
  node_id: string;
  cycle_type: string;
  cycle_no: number | null;
  started_at: string;
  ended_at: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
}

type TaskCycleChoice = Pick<OperationCycle, 'cycle_id' | 'node_id' | 'cycle_type' | 'cycle_no' | 'started_at'> & {
  node_code: string | null;
  node_name: string;
};

const TASK_CYCLE_CHOICES = `SELECT c.cycle_id,c.node_id,c.cycle_type,c.cycle_no,c.started_at,
    n.node_code,n.display_name AS node_name
  FROM operation_cycles c JOIN cp_graph_nodes n ON n.node_id=c.node_id
  JOIN process_defs p ON p.process_code=n.process_code
  WHERE n.process_code=? AND n.is_active=1 AND c.ended_at IS NULL`;

export interface StartCycleParams {
  node_id: string;
  cycle_type: string;
  started_at?: string;       // 默认现在（ISO）
  notes?: string | null;
  created_by?: string | null;
}

export interface UpdateCycleParams {
  cycle_type?: string;
  started_at?: string;
  ended_at?: string | null;
  notes?: string | null;
}

class CycleRepository {
  /** 列出某节点的全部周期，按开始时间倒序（前端分页）。 */
  listByNode(nodeId: string): OperationCycle[] {
    return getDatabase()
      .prepare('SELECT * FROM operation_cycles WHERE node_id = ? ORDER BY started_at DESC, cycle_id DESC')
      .all(nodeId) as OperationCycle[];
  }

  /** 列出全部进行中周期（ended_at IS NULL），供任务关联下拉。 */
  listInProgress(): OperationCycle[] {
    return getDatabase()
      .prepare('SELECT * FROM operation_cycles WHERE ended_at IS NULL ORDER BY started_at DESC')
      .all() as OperationCycle[];
  }

  assertTaskCycleScope(actor: CurrentUser, processCode: string): void {
    // 校验当前账号仍然有效，不能因保留了旧管理员会话而跨工艺关联。
    const db = getDatabase();
    const active = db.prepare('SELECT 1 FROM users WHERE id=? AND username=? AND role=? AND is_active=1')
      .get(actor.id, actor.username, actor.role);
    if (!active || !processCode.trim()) throw new EntityAccessError('ENTITY_ACCESS_DENIED', '无法核实当前工艺权限');
    assertHistorianProcessScope(db, actor, processCode);
  }

  listTaskCycleChoices(processCode: string): TaskCycleChoice[] {
    return getDatabase().prepare(TASK_CYCLE_CHOICES + ' ORDER BY c.started_at DESC,c.cycle_id DESC')
      .all(processCode) as TaskCycleChoice[];
  }

  isTaskCycleSelectable(processCode: string, cycleId: number): boolean {
    return !!getDatabase().prepare(TASK_CYCLE_CHOICES + ' AND c.cycle_id=?').get(processCode, cycleId);
  }

  getCycle(cycleId: number): OperationCycle | null {
    return (getDatabase()
      .prepare('SELECT * FROM operation_cycles WHERE cycle_id = ?')
      .get(cycleId) as OperationCycle | undefined) ?? null;
  }

  /**
   * G2t：用所属工艺的生效日历把绝对时间翻译成生产日/班次/检修与周期相对坐标。
   * 该值只读派生，原始周期时间戳始终是审计事实来源。
   */
  getTimeCoordinate(cycleId: number, at?: string): Record<string, unknown> | null {
    const cycle = this.getCycle(cycleId);
    if (!cycle) return null;
    const timestamp = at || new Date().toISOString();
    const node = getDatabase().prepare('SELECT process_code FROM cp_graph_nodes WHERE node_id=?').get(cycle.node_id) as { process_code: string | null } | undefined;
    if (!node?.process_code) {
      return plantCalendarService.coordinate(null, timestamp, cycle);
    }
    return plantCalendarService.coordinate(plantCalendarService.resolve(node.process_code, timestamp), timestamp, cycle);
  }

  /**
   * P0-A3 特征契约单一事实来源：由任务的 cycle_id / cycle_phase_hours 派生工况相位特征。
   * 训练侧（ml:trainFromArchived）与预测侧（task-context-builder → _extract_feature_row）
   * 必须共用本方法，确保 ML 特征列命名/口径完全一致（列名永不更改）：
   *   - cycle_phase_hours：数据对应周期内第几小时（直接取任务字段）
   *   - run_length_days  ：周期节点自上次烧焦/检修运行天数（health_baseline_at → 周期 started_at）
   * 同时返回 cycle_type/cycle_no/started_at 供六层包生成自然语言（ML 不消费这三项）。
   * 无周期/无健康基准时对应键缺省（不臆造 0），消费方按缺失处理。
   */
  getCycleContext(
    cycleId: number | null | undefined,
    cyclePhaseHours: number | null | undefined,
  ): {
    cycle_phase_hours?: number;
    run_length_days?: number;
    cycle_type?: string;
    cycle_no?: number | null;
    started_at?: string;
    node_id?: string;
    health?: EquipmentHealthAssessment;
  } {
    const out: {
      cycle_phase_hours?: number; run_length_days?: number;
      cycle_type?: string; cycle_no?: number | null; started_at?: string; node_id?: string;
      health?: EquipmentHealthAssessment;
    } = {};
    if (typeof cyclePhaseHours === 'number' && Number.isFinite(cyclePhaseHours)) {
      out.cycle_phase_hours = cyclePhaseHours;
    }
    if (cycleId == null) return out;
    const cycle = this.getCycle(cycleId);
    if (!cycle) return out;
    out.cycle_type = cycle.cycle_type;
    out.cycle_no = cycle.cycle_no;
    out.started_at = cycle.started_at;
    out.node_id = cycle.node_id;
    const nodeProcess = getDatabase()
      .prepare('SELECT process_code FROM cp_graph_nodes WHERE node_id = ?')
      .get(cycle.node_id) as { process_code: string | null } | undefined;
    out.health = equipmentHealthService.assess(cycle.node_id, {
      cycleId: cycle.cycle_id,
      processCode: nodeProcess?.process_code ?? null,
      asOf: cycle.ended_at ?? undefined,
    });
    // run_length_days = 周期节点 health_baseline_at → 本周期 started_at（历史事实，可复现）
    const node = getDatabase()
      .prepare('SELECT health_baseline_at FROM cp_graph_nodes WHERE node_id = ?')
      .get(cycle.node_id) as { health_baseline_at: string | null } | undefined;
    const rl = getRunLengthDays(node?.health_baseline_at, cycle.started_at);
    if (rl != null) out.run_length_days = rl;
    return out;
  }

  /**
   * 开始新周期。事务内：①结束该节点上一个同类型进行中周期（ended_at = 新 started_at）；
   * ②cycle_no = 该节点 MAX(cycle_no)+1；③插入新周期。
   * @throws cycle_type 非法时抛错（阻断脏值落库）。
   */
  startCycle(params: StartCycleParams): OperationCycle {
    if (!isValidCycleType(params.cycle_type)) {
      throw new Error(`非法周期类型：${params.cycle_type}`);
    }
    const db = getDatabase();
    const startedAt = params.started_at || new Date().toISOString();

    const txn = db.transaction((): number => {
      // ① 结束上一个同节点同类型进行中周期
      db.prepare(
        `UPDATE operation_cycles SET ended_at = ?
         WHERE node_id = ? AND cycle_type = ? AND ended_at IS NULL`
      ).run(startedAt, params.node_id, params.cycle_type);

      // ② 取该节点下一个序号
      const maxRow = db.prepare(
        'SELECT MAX(cycle_no) AS mx FROM operation_cycles WHERE node_id = ?'
      ).get(params.node_id) as { mx: number | null };
      const nextNo = (maxRow.mx ?? 0) + 1;

      // ③ 插入
      const info = db.prepare(
        `INSERT INTO operation_cycles (node_id, cycle_type, cycle_no, started_at, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        params.node_id, params.cycle_type, nextNo, startedAt,
        params.notes ?? null, params.created_by ?? null,
      );
      return Number(info.lastInsertRowid);
    });

    const newId = txn();
    return this.getCycle(newId)!;
  }

  /** 结束周期（设置 ended_at，默认现在）。返回是否有行被更新。 */
  endCycle(cycleId: number, endedAt?: string): boolean {
    const result = getDatabase()
      .prepare('UPDATE operation_cycles SET ended_at = ? WHERE cycle_id = ? AND ended_at IS NULL')
      .run(endedAt || new Date().toISOString(), cycleId);
    return result.changes > 0;
  }

  /** 更新周期字段（类型/起止/备注）。 */
  updateCycle(cycleId: number, params: UpdateCycleParams): boolean {
    if (params.cycle_type !== undefined && !isValidCycleType(params.cycle_type)) {
      throw new Error(`非法周期类型：${params.cycle_type}`);
    }
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (params.cycle_type !== undefined) { sets.push('cycle_type = ?'); vals.push(params.cycle_type); }
    if (params.started_at !== undefined) { sets.push('started_at = ?'); vals.push(params.started_at); }
    if (params.ended_at !== undefined)   { sets.push('ended_at = ?');   vals.push(params.ended_at); }
    if (params.notes !== undefined)      { sets.push('notes = ?');      vals.push(params.notes); }
    if (sets.length === 0) return false;
    vals.push(cycleId);
    const result = getDatabase()
      .prepare(`UPDATE operation_cycles SET ${sets.join(', ')} WHERE cycle_id = ?`)
      .run(...vals as unknown[]);
    return result.changes > 0;
  }

  /**
   * 删除周期。若被 analysis_tasks.cycle_id 引用则阻断（返回引用任务编号列表）。
   * @returns { ok: true } 已删除；{ ok: false, blockedByTaskIds } 被引用阻断。
   */
  deleteCycle(cycleId: number): { ok: boolean; blockedByTaskIds?: number[] } {
    const db = getDatabase();
    const refs = db.prepare(
      'SELECT id FROM analysis_tasks WHERE cycle_id = ?'
    ).all(cycleId) as Array<{ id: number }>;
    if (refs.length > 0) {
      return { ok: false, blockedByTaskIds: refs.map(r => r.id) };
    }
    db.prepare('DELETE FROM operation_cycles WHERE cycle_id = ?').run(cycleId);
    return { ok: true };
  }
}

export const cycleRepository = new CycleRepository();
