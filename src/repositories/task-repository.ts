import { getDatabase } from '../main/database';
import { AnalysisTask } from '../shared/types';
import { TaskType, TaskStatus, TaskSource, ConfidentialityLevel } from '../shared/enums';
import { v4 as uuidv4 } from 'uuid';
import { batchTraceService } from '../services/batch-trace-service';
import { getActiveMode } from '../services/runtime-mode-service';
import { executeTaskCascade, previewTaskCascadeImpact, type CascadeImpactRow } from './task-cascade-policy';

/**
 * V6.8 S4-2a：放大推演任务（task_type='scale_up_deduction'）的创建授权。
 *
 * 放大推演任务的数值是「起始规模基准值贴着目标级字段名」，只能由放大页的 scaleupDeduction:create 建出
 * （同事务落基准值、写放大档案）。`task:create` 等 IPC 把渲染层传来的 params 原样交给 createTask，
 * 所以授权不能放在 params 里——这里用模块私有 Symbol 做第二个参数：Symbol 过不了 IPC 的结构化克隆，
 * 渲染层既拿不到也伪造不了；进程内只有放大推演服务显式 import 它。
 */
export const SCALEUP_DEDUCTION_CREATE_GRANT: unique symbol = Symbol('scaleup-deduction-create-grant');
export const SCALEUP_DEDUCTION_MANUAL_CREATE_MESSAGE = '放大推演任务只能从放大推演页发起，不能手工新建；请到「放大推演」页选择起始级、目标级与基准任务。';
export const SCALEUP_DEDUCTION_TYPE_LOCKED_MESSAGE = '放大推演任务的类型不能被改动（也不能把别的任务改成放大推演）；它的数值来自放大基准，混作普通任务会污染训练与案例。';

/** 仅接受有限实数（拒绝 NaN/±Infinity/null/非数值），否则返回 null。 */
function _numFinite(x: unknown): number | null {
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
}

/** P1：分页 limit 上界封顶——防渲染进程传入超大 limit 触发内存峰值。 */
const MAX_PAGE_LIMIT = 500;
function clampPageLimit(limit: unknown, fallback: number): number {
  const n = typeof limit === 'number' && Number.isFinite(limit) ? Math.floor(limit) : fallback;
  return Math.min(Math.max(1, n), MAX_PAGE_LIMIT);
}

/**
 * P6-1 时序导数特征（特征契约·训练侧）。
 *
 * ⚠ 公式必须与预测侧 ml/server.py 的 `_compute_derivative_features` 逐字一致
 * （训练/预测同提交对齐，错位是静默精度灾难）：
 *   {fc}__rate  = (t0 - t1) / dt
 *   {fc}__accel = (t0 - 2*t1 + t2) / dt^2
 *   {fc}__dev   = setpoint - actual            （有设定值与实测值时）
 * 其中：
 *   t0 = current_value（缺失回退 actual_value）；t1/t2 = T-1/T-2 历史切片；
 *   dt = sample_interval_mins（缺失/非正回退 120 分钟，与 DB 列默认一致）。
 * 任一输入缺失/非有限则不产出对应列——由 schema 对齐时中位数填充（新旧模型混用守卫已覆盖）。
 */
export function computeProcessDerivativeFeatures(r: {
  field_code: string;
  actual_value: number | null;
  current_value: number | null;
  value_t_minus_1: number | null;
  value_t_minus_2: number | null;
  setpoint_value: number | null;
  sample_interval_mins: number | null;
}): Record<string, number> {
  const out: Record<string, number> = {};
  const cur = _numFinite(r.current_value);
  const av = _numFinite(r.actual_value);
  const t0 = cur !== null ? cur : av;
  const t1 = _numFinite(r.value_t_minus_1);
  const t2 = _numFinite(r.value_t_minus_2);
  const sp = _numFinite(r.setpoint_value);
  let dt = _numFinite(r.sample_interval_mins);
  if (dt === null || dt <= 0) dt = 120;
  if (t0 !== null && t1 !== null) {
    out[`${r.field_code}__rate`] = (t0 - t1) / dt;
    if (t2 !== null) out[`${r.field_code}__accel`] = (t0 - 2 * t1 + t2) / (dt * dt);
  }
  if (sp !== null && av !== null) {
    out[`${r.field_code}__dev`] = sp - av;
  }
  return out;
}

export class TaskRepository {
  generateTaskCode(at: Date = new Date()): string {
    const dateStr = at.toISOString().slice(0, 10).replace(/-/g, '');
    const seq = uuidv4().slice(0, 8).toUpperCase();
    return `AT-${dateStr}-${seq}`;
  }

  /**
   * 无时区的业务时间按 UTC 解释，保持“业务日期”与任务编码的日期前缀一致。
   * 种子工厂传入的历史时间轴就是这种 ISO 本地表示；正常用户任务仍使用当前
   * UTC 时间。非法锚点直接拒绝，不能静默回退到生成日。
   */
  private resolveBusinessTime(value: string | Date | null | undefined): Date {
    if (value instanceof Date) {
      if (!Number.isFinite(value.getTime())) throw new Error('任务业务时间无效');
      return value;
    }
    if (value == null) return new Date();
    const raw = String(value).trim();
    if (!raw) throw new Error('任务业务时间无效');
    const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw)
      ? `${raw}Z`
      : raw;
    const parsed = new Date(normalized);
    if (!Number.isFinite(parsed.getTime())) throw new Error(`任务业务时间无效：${value}`);
    return parsed;
  }

  createTask(params: {
    task_name: string;
    task_type: TaskType;
    task_source: TaskSource;
    confidentiality_level: ConfidentialityLevel;
    target_summary: string;
    constraint_summary?: string;
    expert_note?: string;
    creator_name: string;
    /** P0-#2 任务归属稳定主键（→users.id）。由 IPC 层从 ctx.currentUser().id 填，绝不信任渲染进程。 */
    creator_user_id?: number | null;
    /**
     * 2026-06-09：运行模式收紧到任务级——创建时可锁定专属路由策略
     * （'cloud_only' | 'local_only' | 'hybrid'），覆盖全局 ai_routing_config.policy；
     * 留空/null = 不锁定，跟随全局默认（与历史行为一致）。
     */
    forced_routing_policy?: string | null;
    /**
     * P0-A3：任务关联操作周期（可选）。cycle_id → operation_cycles；
     * cycle_phase_hours = 数据对应周期内第几小时（前端按周期 started_at 估算，可手改）。
     * cycle_id 由调用方（IPC）校验存在性；此处仅做类型/范围落库。
     */
    cycle_id?: number | null;
    cycle_phase_hours?: number | null;
    /** 生产批次路径使用权威批次锚点；PRODUCTION 文件来源任务可不绑定批次，但必须指定已注册工艺。 */
    production_batch_id?: string | null;
    /** 任务所属工艺。生产批次任务若未显式传入，则从批次权威字段派生。 */
    process_code?: string | null;
    /**
     * 合成数据/内部历史导入的业务时间锚点；IPC 入口会剥离该内部字段，
     * 普通用户任务仍按当前时间生成编码。
     */
    business_at?: string | Date | null;
  }, options?: { scaleupDeductionGrant?: symbol }): AnalysisTask {
    if (params.task_type === TaskType.SCALE_UP_DEDUCTION && options?.scaleupDeductionGrant !== SCALEUP_DEDUCTION_CREATE_GRANT) {
      throw Object.assign(new Error(SCALEUP_DEDUCTION_MANUAL_CREATE_MESSAGE), { errorCode: 'SCALEUP_DEDUCTION_MANUAL_CREATE_FORBIDDEN' });
    }
    const db = getDatabase();
    const runtimeMode = getActiveMode(db);
    const productionBatchId = typeof params.production_batch_id === 'string' && params.production_batch_id.trim()
      ? params.production_batch_id.trim() : null;
    const requestedProcessCode = typeof params.process_code === 'string' && params.process_code.trim()
      ? params.process_code.trim() : null;
    let processCode = requestedProcessCode;
    if (runtimeMode === 'PRODUCTION' && !productionBatchId && !processCode) {
      throw new Error('PRODUCTION 模式创建文件来源任务必须指定工艺');
    }
    let batchGrade: string | null = null;
    if (productionBatchId) {
      const batch = db.prepare('SELECT process_code,status,data_quality_grade FROM production_batches WHERE id=?')
        .get(productionBatchId) as { process_code: string; status: string; data_quality_grade: string | null } | undefined;
      if (!batch) throw new Error('生产批次不存在，不能创建绑定任务');
      if (runtimeMode === 'PRODUCTION' && batch.status !== 'confirmed') {
        throw new Error('PRODUCTION 模式只能绑定已确认的生产批次');
      }
      if (requestedProcessCode && requestedProcessCode !== batch.process_code) {
        throw new Error(`任务工艺 ${requestedProcessCode} 与生产批次工艺 ${batch.process_code} 不一致`);
      }
      // 批次是生产任务工艺归属的权威来源；即使调用方省略 process_code，也不允许新任务落 NULL。
      processCode = batch.process_code;
      batchGrade = batch.data_quality_grade;
    }
    if (runtimeMode === 'PRODUCTION') {
      if (!processCode) {
        throw new Error('PRODUCTION 模式创建任务必须指定工艺');
      }
      if (!productionBatchId) {
        const registeredProcess = db.prepare('SELECT 1 AS found FROM process_defs WHERE process_code=?')
          .get(processCode) as { found: number } | undefined;
        if (!registeredProcess) {
          throw new Error(`PRODUCTION 模式任务工艺未注册：${processCode}`);
        }
      }
    }
    // 文件来源是任务的证据分类；实际文件与逐值血缘由后续导入流程写入。
    // 批次来源则必须已经通过上方的存在性、确认态和工艺一致性校验。
    // V6.8 S4-2b（S4-2a 复核移交①）：放大推演任务的值是「起始规模基准值贴着目标级字段名」，既不是文件来源也不是批次来源，
    // 不论运行模式一律标 scaleup_basis——它不会被当成文件来源任务进批次事后对齐（那里按 file_source 取候选），
    // 任务详情的证据依据如实显示「放大基准值（非目标装置读数）」。
    const evidenceStatus = params.task_type === TaskType.SCALE_UP_DEDUCTION
      ? 'scaleup_basis'
      : runtimeMode === 'PRODUCTION'
        ? (productionBatchId ? 'batch_confirmed' : 'file_source')
        : null;
    const businessTime = this.resolveBusinessTime(params.business_at);
    const now = businessTime.toISOString();

    // 阻断式校验：避免脏值落库（仅允许三种合法策略或 NULL）
    const VALID_POLICIES = new Set(['cloud_only', 'local_only', 'hybrid']);
    const forcedPolicy = params.forced_routing_policy && VALID_POLICIES.has(params.forced_routing_policy)
      ? params.forced_routing_policy
      : null;

    // P0-A3：周期字段（整数 cycle_id / 数值相位，非法值落 NULL）
    const cycleId = (typeof params.cycle_id === 'number' && Number.isFinite(params.cycle_id))
      ? params.cycle_id : null;
    const cyclePhase = (typeof params.cycle_phase_hours === 'number' && Number.isFinite(params.cycle_phase_hours))
      ? params.cycle_phase_hours : null;

    // P0-#2：归属主键（非法/缺省 → NULL = 无主，仅 admin 可见）
    const creatorUserId = (typeof params.creator_user_id === 'number' && Number.isInteger(params.creator_user_id) && params.creator_user_id > 0)
      ? params.creator_user_id : null;

    const stmt = db.prepare(`
      INSERT INTO analysis_tasks (
        task_code, task_name, task_type, task_source, confidentiality_level,
        target_summary, constraint_summary, expert_note, creator_name, creator_user_id,
        task_status, outbound_permission, created_at, updated_at, forced_routing_policy,
        cycle_id, cycle_phase_hours, production_batch_id, process_code, runtime_mode, data_quality_grade,
        evidence_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // analysis_tasks.task_code 保持 UNIQUE。UUID 碰撞极低，但唯一约束是最终
    // 事实源；若恰好撞码，只重生成同一个业务日期的后缀，不改日期锚点。
    let result: ReturnType<typeof stmt.run> | null = null;
    let lastUniqueError: unknown = null;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const taskCode = this.generateTaskCode(businessTime);
      try {
        result = stmt.run(
          taskCode, params.task_name, params.task_type, params.task_source,
          params.confidentiality_level, params.target_summary,
          params.constraint_summary || null, params.expert_note || null,
          params.creator_name, creatorUserId, now, now, forcedPolicy, cycleId, cyclePhase,
          productionBatchId, processCode, runtimeMode, batchGrade, evidenceStatus
        );
        break;
      } catch (error) {
        const message = String((error as { message?: unknown })?.message || error);
        if (!/UNIQUE constraint failed:\s*analysis_tasks\.task_code/.test(message)) throw error;
        lastUniqueError = error;
      }
    }
    if (!result) {
      throw lastUniqueError instanceof Error
        ? lastUniqueError
        : new Error('任务编码生成失败');
    }

    return this.getTaskById(result.lastInsertRowid as number)!;
  }

  getTaskById(taskId: number): AnalysisTask | null {
    const db = getDatabase();
    const row = db.prepare('SELECT * FROM analysis_tasks WHERE id = ?').get(taskId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.mapRowToTask(row);
  }

  getTaskByCode(taskCode: string): AnalysisTask | null {
    const db = getDatabase();
    const row = db.prepare('SELECT * FROM analysis_tasks WHERE task_code = ?').get(taskCode) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.mapRowToTask(row);
  }

  /**
   * P0 越权修复：轻量取任务归属（creator_name），供 IPC 层 operator 归属校验使用。
   * 返回 null 表示任务不存在。注意：当前归属键为 creator_name（= 用户 display_name），
   * 与 listTasks 过滤口径一致；后续应迁移为 creator_user_id（FK→users.id）以根治
   * 同名碰撞 / 改名失主问题。
   */
  getTaskCreatorName(taskId: number): string | null {
    const db = getDatabase();
    const row = db.prepare('SELECT creator_name FROM analysis_tasks WHERE id = ?').get(taskId) as { creator_name?: string } | undefined;
    return row ? (row.creator_name ?? null) : null;
  }

  /**
   * P0-#2：取任务归属主键（creator_user_id），供 IPC 层 operator 归属校验。
   * 返回值：number = 有主；null = 任务不存在 **或** 无主（NULL 归属）。
   * 调用方（assertTaskAccess）须配合"任务是否存在"区分两种 null 语义。
   */
  getTaskCreatorUserId(taskId: number): { exists: boolean; creatorUserId: number | null } {
    const db = getDatabase();
    const row = db.prepare('SELECT creator_user_id FROM analysis_tasks WHERE id = ?').get(taskId) as { creator_user_id?: number | null } | undefined;
    if (!row) return { exists: false, creatorUserId: null };
    return { exists: true, creatorUserId: (row.creator_user_id ?? null) };
  }

  listTasks(params: {
    keyword?: string;
    task_type?: TaskType;
    task_status?: TaskStatus;
    /** 多状态过滤（IN 查询），与 task_status 互斥，task_status 优先 */
    task_statuses?: string[];
    confidentiality_level?: ConfidentialityLevel;
    date_from?: string;
    date_to?: string;
    /** S-12a：按所属工艺过滤（服务端分页下前端无法纯过滤，故下沉到查询） */
    process_code?: string;
    /** P0-#2 越权修复：operator 仅可见自己创建的任务（按 creator_user_id 稳定主键过滤）；admin 不传看全部 */
    creator_user_id?: number;
    /** V6.1 R3：operator 可见自己创建、负责或执行的任务。 */
    access_user_id?: number;
    limit?: number;
    offset?: number;
  }): { tasks: AnalysisTask[]; total: number } {
    const db = getDatabase();
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (params.creator_user_id != null) {
      conditions.push('creator_user_id = ?');
      values.push(params.creator_user_id);
    }
    if (params.access_user_id != null) {
      conditions.push('(creator_user_id = ? OR responsible_user_id = ? OR executor_user_id = ?)');
      values.push(params.access_user_id, params.access_user_id, params.access_user_id);
    }
    if (params.keyword) {
      conditions.push('(task_name LIKE ? OR task_code LIKE ? OR target_summary LIKE ?)');
      const kw = `%${params.keyword}%`;
      values.push(kw, kw, kw);
    }
    if (params.task_type) {
      conditions.push('task_type = ?');
      values.push(params.task_type);
    }
    if (params.process_code) {
      conditions.push('process_code = ?');
      values.push(params.process_code);
    }
    if (params.task_status) {
      conditions.push('task_status = ?');
      values.push(params.task_status);
    } else if (params.task_statuses && params.task_statuses.length > 0) {
      const placeholders = params.task_statuses.map(() => '?').join(', ');
      conditions.push(`task_status IN (${placeholders})`);
      values.push(...params.task_statuses);
    }
    if (params.confidentiality_level) {
      conditions.push('confidentiality_level = ?');
      values.push(params.confidentiality_level);
    }
    if (params.date_from) {
      conditions.push('created_at >= ?');
      values.push(params.date_from);
    }
    if (params.date_to) {
      conditions.push('created_at <= ?');
      values.push(params.date_to);
    }

    // 活跃列表只显示未软归档的任务
    conditions.push('(is_archived IS NULL OR is_archived = 0)');

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = clampPageLimit(params.limit, 50); // P1：上界封顶，防超大 limit 内存峰值
    const offset = Math.max(0, params.offset || 0);

    const countRow = db.prepare(`SELECT COUNT(*) as count FROM analysis_tasks ${whereClause}`).get(...values) as { count: number };
    const rows = db.prepare(`SELECT * FROM analysis_tasks ${whereClause} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(...values, limit, offset) as Record<string, unknown>[];

    return {
      tasks: rows.map(r => this.mapRowToTask(r)),
      total: countRow.count,
    };
  }

  updateTask(taskId: number, updates: Partial<AnalysisTask>): AnalysisTask | null {
    const db = getDatabase();
    const now = new Date().toISOString();

    // V6.8 S4-2a：放大推演任务的类型被锁死——既不能把它改成普通类型（基准值会变成「普通任务数据」进训练），
    // 也不能把普通任务改成放大推演（会绕过放大档案与基准值落行）。
    if ('task_type' in updates) {
      const current = db.prepare('SELECT task_type FROM analysis_tasks WHERE id = ?').get(taskId) as { task_type: string } | undefined;
      const next = String((updates as Record<string, unknown>).task_type ?? '');
      if (current && current.task_type !== next
        && (current.task_type === TaskType.SCALE_UP_DEDUCTION || next === TaskType.SCALE_UP_DEDUCTION)) {
        throw Object.assign(new Error(SCALEUP_DEDUCTION_TYPE_LOCKED_MESSAGE), { errorCode: 'SCALEUP_DEDUCTION_TYPE_LOCKED' });
      }
    }

    const fields: string[] = [];
    const values: unknown[] = [];

    const allowedFields: (keyof AnalysisTask)[] = [
      'task_name', 'task_type', 'task_source', 'linked_batch_code',
      'plant_code', 'shift_code', 'operator_name', 'confidentiality_level',
      'outbound_permission', 'task_status', 'target_summary', 'constraint_summary',
      'expert_note', 'review_status', 'feedback_status', 'analysis_completed_at',
      'cycle_id', 'cycle_phase_hours',
    ];

    for (const field of allowedFields) {
      if (field in updates) {
        fields.push(`${field} = ?`);
        let val = (updates as Record<string, unknown>)[field];
        if (typeof val === 'boolean') val = val ? 1 : 0;
        // P0-A3：周期字段非法值落 NULL（与 createTask 同口径）
        if (field === 'cycle_id' || field === 'cycle_phase_hours') {
          val = (typeof val === 'number' && Number.isFinite(val)) ? val : null;
        }
        values.push(val);
      }
    }

    if (fields.length === 0) return this.getTaskById(taskId);

    fields.push('updated_at = ?');
    values.push(now);
    values.push(taskId);

    db.prepare(`UPDATE analysis_tasks SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    if ('linked_batch_code' in updates) {
      batchTraceService.ensureTaskBatchTrace(taskId);
    }
    return this.getTaskById(taskId);
  }

  /**
   * V6.5 合成工厂的责任人/执行人分派入口。
   *
   * 生产批次的 ACL 校验由 productionBatchAccessService 在调用方完成；仓储只负责
   * 原子写入两个事实列，避免 seed-factory 直接绕过仓储拼 UPDATE。普通 IPC 不暴露
   * 该内部分派方法，用户侧生产任务仍通过 productionBatchTaskService 进入。
   */
  assignTaskParticipants(taskId: number, responsibleUserId: number, executorUserId: number): AnalysisTask | null {
    if (!Number.isInteger(taskId) || taskId <= 0) throw new Error('taskId 必须是正整数');
    if (!Number.isInteger(responsibleUserId) || responsibleUserId <= 0) throw new Error('责任人必须是正整数');
    if (!Number.isInteger(executorUserId) || executorUserId <= 0) throw new Error('执行人必须是正整数');
    const db = getDatabase();
    const result = db.prepare(`UPDATE analysis_tasks
      SET responsible_user_id=?, executor_user_id=?, updated_at=? WHERE id=?`)
      .run(responsibleUserId, executorUserId, new Date().toISOString(), taskId);
    return result.changes === 1 ? this.getTaskById(taskId) : null;
  }

  updateTaskStatus(taskId: number, newStatus: TaskStatus): AnalysisTask | null {
    const updates: Partial<AnalysisTask> = { task_status: newStatus };
    // 进入分析完成态时记录分析完成时间。
    // RESULT_GENERATED 是在线主链路的正常落点；但离线结果导入（task:receiveOfflineResult）
    // 与多模型聚合兜底会直接跳到 AWAITING_EXPERT_DECISION 而跳过 RESULT_GENERATED，
    // 旧逻辑下这两条链路的任务 analysis_completed_at 恒为 NULL（决策中心"分析完成时间"显示"—"、
    // 时长统计失真）。故此处对 AWAITING_EXPERT_DECISION 做补写（仅当尚未记录时），
    // 保证在线 / 离线 / 多模型三条链路都有分析完成时间。
    if (newStatus === TaskStatus.RESULT_GENERATED) {
      updates.analysis_completed_at = new Date().toISOString();
    } else if (newStatus === TaskStatus.AWAITING_EXPERT_DECISION) {
      const existing = this.getTaskById(taskId);
      if (existing && !existing.analysis_completed_at) {
        updates.analysis_completed_at = new Date().toISOString();
      }
    }
    return this.updateTask(taskId, updates);
  }

  /**
   * R6：状态机的唯一 CAS 写入口。调用者必须提供刚刚校验过的旧状态；
   * 受影响行数为 0 表示另一条流程已改变状态，绝不能继续写审计或副作用。
   */
  compareAndSetTaskStatus(taskId: number, expectedStatus: TaskStatus, newStatus: TaskStatus): AnalysisTask | null {
    const db = getDatabase();
    const now = new Date().toISOString();
    const extra = newStatus === TaskStatus.RESULT_GENERATED
      ? ', analysis_completed_at = ?'
      : newStatus === TaskStatus.AWAITING_EXPERT_DECISION
        ? ', analysis_completed_at = COALESCE(analysis_completed_at, ?)'
        : '';
    const result = db.prepare(`UPDATE analysis_tasks SET task_status = ?, updated_at = ?${extra} WHERE id = ? AND task_status = ?`)
      .run(newStatus, now, ...(extra ? [now] : []), taskId, expectedStatus);
    return result.changes === 1 ? this.getTaskById(taskId) : null;
  }

  /**
   * 复活清理：删除归档表（analysis_tasks_archive）中某任务的残留行。
   * 用于 ARCHIVED → DRAFT「复活」时——复活仅改主表 task_status，不动 is_archived，
   * 旧逻辑下归档行仍残留，导致一个已复活、正在重做的任务仍以【旧快照】被 trainFromArchived
   * 计入 ML 训练（哨兵/取样仅按 is_archived 过滤，过滤不到复活态）。复活时清掉旧行，
   * 待任务重新走完流程再次归档时由 archiveTask 重新落最新快照。
   */
  removeArchivedRecord(taskId: number): void {
    const db = getDatabase();
    db.prepare('DELETE FROM analysis_tasks_archive WHERE original_task_id = ?').run(taskId);
  }

  /**
   * 删除一个任务的全部任务所有型数据，并解除应长期保留资料中的来源引用。
   *
   * ⚠ V6.7 J76：这里原本是一张**硬编码 36 项**的平铺表。实机库实测它漏了 **9 张**已声明外键的表
   * （`prediction_observations` 预测台账、`production_evidence_snapshots` 准入证据快照、
   * `decision_run_manifests` …），而且漏表**自己还有孙子表**——`constraint_rule_rejection_sources`
   * 直接挂在清单里本来就有的 `recommendations` 底下，也就是说这条链从写下那天起就会炸。
   *
   * 平铺清单在结构上不可能保持正确：建表的人补了外键，没有任何东西提醒他补清单。
   * 现改为从 schema 现算（[`task-cascade-policy.ts`](./task-cascade-policy.ts)），
   * 每条外键边的处置由 **FK 列是否 NOT NULL** 决定，不由人分类。
   */
  private deleteTaskRelations(db: ReturnType<typeof getDatabase>, taskId: number): void {
    executeTaskCascade(db, taskId);
  }

  /**
   * 预检：彻底删除这个任务会连带动到什么。给确认弹层用——
   * **在按下按钮之前**把连带范围摆出来，而不是删失败之后才说（J76）。
   */
  previewDeleteImpact(taskId: number): { deletes: CascadeImpactRow[]; detaches: CascadeImpactRow[]; unlabeled: string[] } {
    return previewTaskCascadeImpact(getDatabase(), taskId);
  }

  deleteTask(taskId: number): boolean {
    const db = getDatabase();
    const task = this.getTaskById(taskId);
    if (!task || task.task_status !== TaskStatus.DRAFT) return false;
    // 高优先级2.5修复：显式级联删除所有子表数据，避免孤儿记录
    const cascadeDelete = db.transaction(() => {
      this.deleteTaskRelations(db, taskId);
      // 最后删除主任务记录
      db.prepare('DELETE FROM analysis_tasks WHERE id = ?').run(taskId);
    });
    cascadeDelete();
    return true;
  }

  /**
   * 软归档（= 任务回收站 / 移入回收站）：将任务标记为 is_archived=1，从活跃列表隐藏。
   * 保留主表所有数据和关联子表，随时可恢复到归档前状态。
   * 注意：软归档任务【不】参与 ML 训练——listTrainableLiveTasks 明确 `is_archived=0`，
   * 即回收站里的任务被排除（"回收站=不想要的任务"语义）。区别于"状态归档(结案)"
   * （analysis_tasks_archive 表），后者作为 trainFromArchived 数据源①仍参与训练。
   */
  softArchiveTask(taskId: number): { success: boolean; error?: string } {
    const db = getDatabase();
    const raw = db.prepare('SELECT * FROM analysis_tasks WHERE id = ?').get(taskId) as Record<string, unknown> | undefined;
    if (!raw) return { success: false, error: '任务不存在' };
    if (raw.is_archived) return { success: false, error: '任务已在存档中' };
    const now = new Date().toISOString();
    const currentStatus = raw.task_status as string || '';
    db.prepare(
      'UPDATE analysis_tasks SET is_archived = 1, archived_at = ?, pre_archive_status = ?, updated_at = ? WHERE id = ?'
    ).run(now, currentStatus, now, taskId);
    return { success: true };
  }

  /**
   * 恢复软归档任务：清除 is_archived 标记，还原到归档前状态，重新出现在活跃列表。
   */
  restoreArchivedTask(taskId: number): { success: boolean; error?: string } {
    const db = getDatabase();
    const raw = db.prepare('SELECT * FROM analysis_tasks WHERE id = ?').get(taskId) as Record<string, unknown> | undefined;
    if (!raw) return { success: false, error: '任务不存在' };
    if (!raw.is_archived) return { success: false, error: '任务不在存档中，无需恢复' };
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE analysis_tasks SET is_archived = 0, archived_at = NULL, pre_archive_status = NULL, updated_at = ? WHERE id = ?'
    ).run(now, taskId);
    return { success: true };
  }

  /**
   * 获取软归档任务列表（is_archived=1）。
   */
  listSoftArchivedTasks(params: {
    keyword?: string;
    task_type?: string;
    /** P0-#2 越权修复：operator 仅可见自己创建的任务 */
    creator_user_id?: number;
    access_user_id?: number;
    limit?: number;
    offset?: number;
  }): { tasks: AnalysisTask[]; total: number } {
    const db = getDatabase();
    const conditions: string[] = ['is_archived = 1'];
    const values: unknown[] = [];

    if (params.creator_user_id != null) {
      conditions.push('creator_user_id = ?');
      values.push(params.creator_user_id);
    }
    if (params.access_user_id != null) {
      conditions.push('(creator_user_id = ? OR responsible_user_id = ? OR executor_user_id = ?)');
      values.push(params.access_user_id, params.access_user_id, params.access_user_id);
    }
    if (params.keyword) {
      conditions.push('(task_name LIKE ? OR task_code LIKE ? OR target_summary LIKE ?)');
      const kw = `%${params.keyword}%`;
      values.push(kw, kw, kw);
    }
    if (params.task_type) {
      conditions.push('task_type = ?');
      values.push(params.task_type);
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const limit = clampPageLimit(params.limit, 50); // P1：上界封顶
    const offset = Math.max(0, params.offset ?? 0);

    const countRow = db.prepare(`SELECT COUNT(*) as count FROM analysis_tasks ${whereClause}`).get(...values) as { count: number };
    const rows = db.prepare(`SELECT * FROM analysis_tasks ${whereClause} ORDER BY archived_at DESC LIMIT ? OFFSET ?`).all(...values, limit, offset) as Record<string, unknown>[];

    return {
      tasks: rows.map(r => this.mapRowToTask(r)),
      total: countRow.count,
    };
  }

  /**
   * 强制级联删除：不限制任务状态，用于用户手动确认删除。
   * 流程：先删所有子表数据，再删主记录。
   */
  deleteTaskWithCascade(taskId: number): { success: boolean; error?: string } {
    const db = getDatabase();
    const raw = db.prepare('SELECT id FROM analysis_tasks WHERE id = ?').get(taskId) as { id: number } | undefined;
    if (!raw) return { success: false, error: '任务不存在' };

    const cascadeDelete = db.transaction(() => {
      this.deleteTaskRelations(db, taskId);
      db.prepare('DELETE FROM analysis_tasks WHERE id = ?').run(taskId);
    });
    cascadeDelete();
    return { success: true };
  }

  cloneTask(taskId: number, creatorName: string, creatorUserId?: number | null): AnalysisTask | null {
    const source = this.getTaskById(taskId);
    if (!source) return null;
    // V6.8 S4-2a：放大推演任务不可复制——这里把 task_type 原样交给 createTask，而 createTask 对放大类型要求创建授权，
    // 所以克隆放大任务会被 createTask 拒掉（门里有克隆用例；不另写一道重复的判断）。

    // 高优先级2.6修复：克隆时字段冲突规避
    // - 不复制 task_code（createTask 内部会重新生成唯一编码）
    // - 不复制 created_at/updated_at（createTask 内部 datetime('now')）
    // - 不复制 task_status（强制重置为 draft）
    // - 不复制 outbound_permission（重置为0）
    // - 重置 review_status / feedback_status
    return this.createTask({
      task_name: `${source.task_name} (副本)`,
      task_type: source.task_type,
      task_source: TaskSource.HISTORY_COPY,
      confidentiality_level: source.confidentiality_level,
      target_summary: source.target_summary,
      constraint_summary: source.constraint_summary || undefined,
      expert_note: source.expert_note || undefined,
      creator_name: creatorName,
      creator_user_id: creatorUserId ?? null, // P0-#2：克隆出的新任务归属 = 克隆者
      // V6.8 Z1 ㊳：工艺、批次锚点与任务级路由锁随任务定义一起复制。此前三者都没带，
      // PRODUCTION 模式下 createTask 以「文件来源任务必须指定工艺」拒绝——克隆在正式环境恒失败。
      // 批次仍由 createTask 按运行模式重新校验（未确认批次照旧拒绝），不因克隆而放宽。
      process_code: source.process_code ?? null,
      production_batch_id: source.production_batch_id ?? null,
      forced_routing_policy: source.forced_routing_policy ?? null,
      // 注：以下字段在createTask中会被强制重置：
      // task_code 重新生成；task_status='draft'；outbound_permission=0；时间戳取当前
    });
  }

  private mapRowToTask(row: Record<string, unknown>): AnalysisTask {
    return {
      id: row.id as number,
      task_code: row.task_code as string,
      task_name: row.task_name as string,
      task_type: row.task_type as TaskType,
      task_source: row.task_source as TaskSource,
      linked_batch_code: row.linked_batch_code as string | null,
      plant_code: row.plant_code as string | null,
      shift_code: row.shift_code as string | null,
      operator_name: row.operator_name as string | null,
      creator_name: row.creator_name as string,
      creator_user_id: (row.creator_user_id as number | null) ?? null,
      responsible_user_id: (row.responsible_user_id as number | null) ?? null,
      executor_user_id: (row.executor_user_id as number | null) ?? null,
      confidentiality_level: row.confidentiality_level as ConfidentialityLevel,
      outbound_permission: Boolean(row.outbound_permission),
      task_status: row.task_status as TaskStatus,
      target_summary: row.target_summary as string,
      constraint_summary: row.constraint_summary as string | null,
      expert_note: row.expert_note as string | null,
      review_status: row.review_status as string | null,
      feedback_status: row.feedback_status as string | null,
      created_at: row.created_at as string,
      updated_at: row.updated_at as string,
      is_archived: row.is_archived as number | null,
      archived_at: row.archived_at as string | null,
      pre_archive_status: row.pre_archive_status as string | null,
      analysis_completed_at: (row.analysis_completed_at as string | null) ?? undefined,
      routing_mode: (row.routing_mode as string | null) ?? undefined,
      forced_routing_policy: (row.forced_routing_policy as string | null) ?? null,
      cycle_id: (row.cycle_id as number | null) ?? null,
      cycle_phase_hours: (row.cycle_phase_hours as number | null) ?? null,
      process_code: (row.process_code as string | null) ?? null,
      production_batch_id: (row.production_batch_id as string | null) ?? null,
      runtime_mode: (row.runtime_mode as string | null) ?? null,
      evidence_status: (row.evidence_status as string | null) ?? null,
      data_quality_grade: (row.data_quality_grade as string | null) ?? null,
      data_origin: (row.data_origin as string | null) ?? null,
      unread: (row.unread as number | null) ?? 0,
    };
  }

  /** #12/#22：设置/清除任务未读标志（流转到新中心置 1，用户点开对应中心清 0）。 */
  setUnread(taskId: number, unread: boolean): void {
    const db = getDatabase();
    db.prepare('UPDATE analysis_tasks SET unread = ? WHERE id = ?').run(unread ? 1 : 0, taskId);
  }

  saveTaskModelResult(result: { task_id: number; model_config_id: number; model_name: string; call_source: string; raw_response?: string; restored_response?: string; rule_check_json?: string; confidence_score?: number; status: string; error_message?: string }): number {
    const db = getDatabase();
    const res = db.prepare(`
      INSERT INTO task_model_results (task_id, model_config_id, model_name, call_source, raw_response, restored_response, rule_check_json, confidence_score, status, error_message)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(result.task_id, result.model_config_id, result.model_name, result.call_source,
      result.raw_response ?? null, result.restored_response ?? null, result.rule_check_json ?? null,
      result.confidence_score ?? null, result.status, result.error_message ?? null);
    return Number(res.lastInsertRowid);
  }

  listTaskModelResults(taskId: number): Array<{ id: number; model_config_id: number; model_name: string; call_source: string; raw_response: string | null; restored_response: string | null; rule_check_json: string | null; confidence_score: number | null; status: string; created_at: string }> {
    const db = getDatabase();
    return db.prepare('SELECT id, model_config_id, model_name, call_source, raw_response, restored_response, rule_check_json, confidence_score, status, called_at as created_at FROM task_model_results WHERE task_id = ? ORDER BY id').all(taskId) as Array<{ id: number; model_config_id: number; model_name: string; call_source: string; raw_response: string | null; restored_response: string | null; rule_check_json: string | null; confidence_score: number | null; status: string; created_at: string }>;
  }

  // ── F 真·多模型主流程：每模型仲裁 meta（FK-free 独立表 task_model_arbitration）──
  /** 写入一条模型分发结果行，返回行 id。 */
  insertModelArbitration(row: { task_id: number; provider_id: string | null; model_name: string; status: string; recommendation_count: number; error_message?: string | null; dispatch_round?: string | null }): number {
    const db = getDatabase();
    const res = db.prepare(`
      INSERT INTO task_model_arbitration (task_id, provider_id, model_name, status, recommendation_count, error_message, dispatch_round)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(row.task_id, row.provider_id ?? null, row.model_name, row.status, row.recommendation_count,
      row.error_message ?? null, row.dispatch_round ?? null);
    return Number(res.lastInsertRowid);
  }

  /** 跑完全部 provider 后回写每行仲裁分。 */
  updateModelArbitration(id: number, arbitrationScore: number | null, arbBreakdownJson: string | null): void {
    const db = getDatabase();
    db.prepare('UPDATE task_model_arbitration SET arbitration_score = ?, arb_breakdown_json = ? WHERE id = ?')
      .run(arbitrationScore, arbBreakdownJson, id);
  }

  /** 决策中心读取：本任务最近一次分发批次的每模型 meta（按 created_at 降序取最新 dispatch_round）。 */
  listModelArbitration(taskId: number): Array<{ id: number; provider_id: string | null; model_name: string; status: string; recommendation_count: number; arbitration_score: number | null; arb_breakdown_json: string | null; error_message: string | null; dispatch_round: string | null; created_at: string }> {
    const db = getDatabase();
    const latest = db.prepare('SELECT dispatch_round FROM task_model_arbitration WHERE task_id = ? ORDER BY id DESC LIMIT 1').get(taskId) as { dispatch_round: string | null } | undefined;
    if (!latest || latest.dispatch_round == null) return [];
    return db.prepare(
      'SELECT id, provider_id, model_name, status, recommendation_count, arbitration_score, arb_breakdown_json, error_message, dispatch_round, created_at FROM task_model_arbitration WHERE task_id = ? AND dispatch_round = ? ORDER BY (arbitration_score IS NULL), arbitration_score DESC, id'
    ).all(taskId, latest.dispatch_round) as Array<{ id: number; provider_id: string | null; model_name: string; status: string; recommendation_count: number; arbitration_score: number | null; arb_breakdown_json: string | null; error_message: string | null; dispatch_round: string | null; created_at: string }>;
  }

  /**
   * 构建任务的【原始】扁平特征 context，供 ML 训练跨任务复用。
   *   features = 工艺参数 actual_value + 时序导数 + 原料指标 value_number + 周期轨迹特征
   *   labels   = 产品质量 actual/current 值（模型预测目标）
   *   dq_flag_count = 数据质量标记数（人工录入可信度特征）
   * 全部为原始物理值——本地可信 ML 在原始空间训练/预测才自洽（脱敏仅用于外发）。
   *
   * 方案 A 解耦：本方法不再绑定"归档时刻"。归档（archiveTask）持久化它到 snapshot，
   * 而"反馈完成/复盘完成"的活跃任务由 ML 训练侧现场调用本方法即时构建——
   * 使 ML 飞轮不再依赖人工归档（归档回归"回收站/结案"语义）。
   * 主表子表数据在反馈完成后已稳定，现场构建与归档快照特征契约逐字一致。
   */
  buildFeatureContextForTask(taskId: number): { features: Record<string, number>; labels: Record<string, number>; dq_flag_count: number } | null {
    const db = getDatabase();
    const task = this.getTaskById(taskId);
    if (!task) return null;
    // V6.8 S4-2a（§3.6）：放大推演任务的数值是起始规模基准值贴着目标级字段名，不是目标装置的真实观测——
    // 归档快照与「反馈完成即训练」两条路径共用本方法，在这里返回 null 即两路都拿不到特征。
    if (task.task_type === TaskType.SCALE_UP_DEDUCTION) return null;
    try {
      const features: Record<string, number> = {};
      const labels: Record<string, number> = {};
      // P6-1：拉取时序切片列以计算导数特征（不再用 actual_value IS NOT NULL 过滤——
      // 即便实测值缺失，只要有 current_value/T-1 仍可产出 rate/accel）。
      const pmRows = db.prepare(
        `SELECT field_code, actual_value, current_value, value_t_minus_1, value_t_minus_2,
                setpoint_value, sample_interval_mins, fluctuation_value
           FROM task_process_metric_values WHERE task_id = ?`
      ).all(taskId) as Array<{
        field_code: string;
        actual_value: number | null;
        current_value: number | null;
        value_t_minus_1: number | null;
        value_t_minus_2: number | null;
        setpoint_value: number | null;
        sample_interval_mins: number | null;
        fluctuation_value: number | null;
      }>;
      for (const r of pmRows) {
        if (!r.field_code) continue;
        // 基础特征：工艺参数实测值（与既有契约一致，仅在 actual_value 为数值时写入）
        if (typeof r.actual_value === 'number' && Number.isFinite(r.actual_value)) {
          features[r.field_code] = r.actual_value;
        }
        // V6.1 M9（window_feature_schema winfeat.v1 · window.std）：稳态窗落表把 std 写在
        // fluctuation_value 列，任务训练特征必须产出 {fc}__std——historian 配对训练样本带
        // 该列，预测侧 _extract_feature_row 也读同列产出同键；任务路径不产出就是三侧契约
        // 断点（训练有 __std 而预测/任务训练静默缺失）。
        if (typeof r.fluctuation_value === 'number' && Number.isFinite(r.fluctuation_value)) {
          features[`${r.field_code}__std`] = r.fluctuation_value;
        }
        // P6-1 时序导数三族（公式与预测侧 ml/server.py 逐字一致）
        const deriv = computeProcessDerivativeFeatures(r);
        for (const k of Object.keys(deriv)) features[k] = deriv[k];
      }
      const rmRows = db.prepare(
        'SELECT field_code, value_number FROM task_raw_material_metric_values WHERE task_id = ? AND value_number IS NOT NULL'
      ).all(taskId) as Array<{ field_code: string; value_number: number }>;
      for (const r of rmRows) if (typeof r.value_number === 'number') features[r.field_code] = r.value_number;
      const prRows = db.prepare(
        'SELECT field_code, actual_value_number, current_value_number FROM task_product_result_values WHERE task_id = ?'
      ).all(taskId) as Array<{ field_code: string; actual_value_number: number | null; current_value_number: number | null }>;
      for (const r of prRows) {
        const v = r.actual_value_number ?? r.current_value_number;
        if (typeof v === 'number') labels[r.field_code] = v;
      }
      const dqCount = (db.prepare('SELECT COUNT(*) as cnt FROM task_data_quality_flags WHERE task_id = ?').get(taskId) as { cnt: number }).cnt;
      // P0-D2：周期轨迹特征——任务关联了已结束周期时，合并 cycle_features 缓存
      // （{field_code}__cyc_max/__cyc_min/__cyc_mean/__cyc_rise_rate/__cyc_integral，
      // 与预测侧 ml/server.py 的 _CYC_TRAJ_SUFFIXES 逐字一致，特征契约，永不改名）。
      if (task.cycle_id != null) {
        const cfRows = db.prepare(
          'SELECT field_code, features_json FROM cycle_features WHERE cycle_id = ?'
        ).all(task.cycle_id) as Array<{ field_code: string; features_json: string }>;
        for (const r of cfRows) {
          if (!r.field_code) continue;
          let stats: { max?: number; min?: number; mean?: number; rise_rate?: number; integral?: number };
          try { stats = JSON.parse(r.features_json); } catch { continue; }
          if (typeof stats.max === 'number') features[`${r.field_code}__cyc_max`] = stats.max;
          if (typeof stats.min === 'number') features[`${r.field_code}__cyc_min`] = stats.min;
          if (typeof stats.mean === 'number') features[`${r.field_code}__cyc_mean`] = stats.mean;
          if (typeof stats.rise_rate === 'number') features[`${r.field_code}__cyc_rise_rate`] = stats.rise_rate;
          if (typeof stats.integral === 'number') features[`${r.field_code}__cyc_integral`] = stats.integral;
        }
      }
      return { features, labels, dq_flag_count: dqCount };
    } catch (e) {
      console.warn('[buildFeatureContextForTask] 构建特征 context 失败:', e);
      return null;
    }
  }

  /**
   * 方案 A 解耦：列出"已完成、可即时构建特征训练"的活跃任务（未归档）。
   * 状态为 feedback_completed / review_completed——此时反馈实测值已落库、子表数据稳定。
   * 已归档任务（task_status='archived'）自然被排除（它们由归档快照供训练，二者不重叠）。
   * 软归档（is_archived=1）任务也排除，避免回收站里的任务参与训练。
   */
  listTrainableLiveTasks(): Array<{ id: number; task_type: string; process_code: string | null; production_batch_id: string | null; cycle_id: number | null; cycle_phase_hours: number | null }> {
    const db = getDatabase();
    return db.prepare(
      `SELECT id, task_type, process_code, production_batch_id, cycle_id, cycle_phase_hours
         FROM analysis_tasks
        WHERE task_status IN ('feedback_completed','review_completed')
          AND (is_archived IS NULL OR is_archived = 0)
          AND task_type <> 'scale_up_deduction'`
    ).all() as Array<{ id: number; task_type: string; process_code: string | null; production_batch_id: string | null; cycle_id: number | null; cycle_phase_hours: number | null }>;
  }

  /**
   * 将 review_completed 状态的任务归档到 analysis_tasks_archive 表，
   * 同时更新主表状态为 archived，主表数据保留（不删除）以保持外键完整性。
   *
   * snapshot_json 中保存整个任务快照（含 recommendations、feedbacks 计数摘要），
   * 便于归档后查阅而无需关联多张子表。
   */
  archiveTask(taskId: number, archivedBy: string): { success: boolean; error?: string } {
    const db = getDatabase();
    const task = this.getTaskById(taskId);
    if (!task) return { success: false, error: '任务不存在' };
    if (task.task_status !== TaskStatus.REVIEW_COMPLETED && task.task_status !== TaskStatus.ARCHIVED) {
      return { success: false, error: `任务状态 ${task.task_status} 不允许归档，需为 review_completed` };
    }

    // #11 幂等：归档表已有该任务行(如曾结案→复活回草稿→再次走完流程)时，
    // 不再直接报错(旧逻辑 return {success:false} 不抛错，外层事务不回滚→主表状态
    // 已被改成 archived 却无新归档行，数据不一致)。改为事务内 delete+insert 刷新快照。
    const existing = db.prepare('SELECT id FROM analysis_tasks_archive WHERE original_task_id = ?').get(taskId) as { id: number } | undefined;

    // 构建快照摘要
    const recCount = (db.prepare('SELECT COUNT(*) as cnt FROM recommendations WHERE task_id = ?').get(taskId) as { cnt: number }).cnt;
    const feedCount = (db.prepare('SELECT COUNT(*) as cnt FROM execution_feedbacks WHERE task_id = ?').get(taskId) as { cnt: number }).cnt;

    // 方案① + Item 2：持久化【原始】扁平特征 context，供 ML 训练跨任务复用。
    // 构建逻辑已抽出为 buildFeatureContextForTask()，归档与"反馈完成即可训练"两处共用同一契约。
    const featureContext = this.buildFeatureContextForTask(taskId);

    const snapshot = JSON.stringify({
      task_code: task.task_code,
      task_type: task.task_type,
      target_summary: task.target_summary,
      recommendation_count: recCount,
      feedback_count: feedCount,
      archived_at: new Date().toISOString(),
      feature_context: featureContext,
    });

    const doArchive = db.transaction(() => {
      if (existing) {
        db.prepare('DELETE FROM analysis_tasks_archive WHERE original_task_id = ?').run(taskId);
      }
      db.prepare(`
        INSERT INTO analysis_tasks_archive (
          original_task_id, task_code, task_name, task_type, task_source,
          linked_batch_code, plant_code, shift_code, operator_name, creator_name, creator_user_id,
          confidentiality_level, task_status, target_summary, constraint_summary,
          expert_note, review_status, feedback_status,
          task_created_at, task_updated_at, snapshot_json, archived_by, process_code
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        taskId, task.task_code, task.task_name, task.task_type, task.task_source,
        task.linked_batch_code ?? null, task.plant_code ?? null,
        task.shift_code ?? null, task.operator_name ?? null, task.creator_name, task.creator_user_id ?? null,
        task.confidentiality_level, task.task_status, task.target_summary,
        task.constraint_summary ?? null, task.expert_note ?? null,
        task.review_status ?? null, task.feedback_status ?? null,
        task.created_at, task.updated_at, snapshot, archivedBy,
        // #18/#25 P4b：落归档行的工艺归属，供 trainFromArchived 按工艺分组训练
        task.process_code ?? null
      );
      // 更新主表状态为 archived
      const now = new Date().toISOString();
      db.prepare('UPDATE analysis_tasks SET task_status = ?, updated_at = ? WHERE id = ?').run('archived', now, taskId);
    });

    doArchive();
    return { success: true };
  }

  listArchivedTasks(params: {
    keyword?: string;
    task_type?: string;
    date_from?: string;
    date_to?: string;
    /** P0-#2 越权修复：operator 仅可见自己创建的任务 */
    creator_user_id?: number;
    access_user_id?: number;
    limit?: number;
    offset?: number;
  }): { tasks: Array<Record<string, unknown>>; total: number } {
    const db = getDatabase();
    const conditions: string[] = [];
    const values: unknown[] = [];

    // #4 数据完整性：排除"已结案归档后又被移入回收站(主表 is_archived=1)"的任务。
    // 这类任务语义上属于回收站(不想要)，不应再出现在「已归档」列表，也【不得】进入
    //  trainFromArchived 数据源①(本方法是其来源)。用相关子查询，避免与 SELECT * 列名冲突。
    conditions.push(
      'NOT EXISTS (SELECT 1 FROM analysis_tasks a WHERE a.id = analysis_tasks_archive.original_task_id AND a.is_archived = 1)'
    );

    if (params.creator_user_id != null) {
      conditions.push('creator_user_id = ?');
      values.push(params.creator_user_id);
    }
    if (params.access_user_id != null) {
      conditions.push(`EXISTS (
        SELECT 1 FROM analysis_tasks access_task
        WHERE access_task.id=analysis_tasks_archive.original_task_id
          AND (
            access_task.creator_user_id=?
            OR access_task.responsible_user_id=?
            OR access_task.executor_user_id=?
          )
      )`);
      values.push(params.access_user_id, params.access_user_id, params.access_user_id);
    }
    if (params.keyword) {
      conditions.push('(task_name LIKE ? OR task_code LIKE ?)');
      const kw = `%${params.keyword}%`;
      values.push(kw, kw);
    }
    if (params.task_type) {
      conditions.push('task_type = ?');
      values.push(params.task_type);
    }
    if (params.date_from) {
      conditions.push('archived_at >= ?');
      values.push(params.date_from);
    }
    if (params.date_to) {
      conditions.push('archived_at <= ?');
      values.push(params.date_to);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = clampPageLimit(params.limit, 50); // P1：上界封顶
    const offset = Math.max(0, params.offset ?? 0);

    const countRow = db.prepare(`SELECT COUNT(*) as count FROM analysis_tasks_archive ${whereClause}`).get(...values) as { count: number };
    const rows = db.prepare(
      `SELECT * FROM analysis_tasks_archive ${whereClause} ORDER BY archived_at DESC LIMIT ? OFFSET ?`
    ).all(...values, limit, offset) as Array<Record<string, unknown>>;

    return { tasks: rows, total: countRow.count };
  }

  saveExportLog(taskId: number, exportPath: string, exportHash: string): number {
    const db = getDatabase();
    const res = db.prepare('INSERT INTO task_export_logs (task_id, export_file_path, export_hash) VALUES (?, ?, ?)').run(taskId, exportPath, exportHash);
    return Number(res.lastInsertRowid);
  }

  /**
   * V6.7 J62：把**已导出的那一行**标成已导入。
   *
   * 原实现叫 `saveImportLog`，做的是 `INSERT` ——而且全仓库**零调用方**（又一个死层）：
   * 离线回包导入成功后 `task_export_logs.import_status` 永远停在 `pending`，
   * 导出台账能看到"导出过几次"，看不到"哪一次的回包回来了"。
   *
   * 为什么必须是 UPDATE 不是 INSERT：一次导出与它的回包是**同一件事的两端**。
   * 再插一行的话，同一次导出会有两行、且谁是谁说不清——台账反而更难读。
   * 认领靠回包自带的 `input_manifest_sha256`（= 导出时记下的 `export_hash`），不靠时间顺序猜。
   *
   * ⚠ `import_file_path` 刻意留 NULL：渲染层只上送文件**内容**、不上送路径
   * （`task:receiveOfflineResult(taskId, jsonTexts, operatorName)`），这里没有真实路径可填。
   * 与其往一个叫"路径"的列里塞别的东西，不如留空——要填它得先改 IPC 契约，不在本条范围。
   *
   * @returns 实际更新的行数（0 = 没有匹配的导出记录，调用方据此决定要不要留痕）
   */
  markExportLogImported(taskId: number, exportHash: string): number {
    const db = getDatabase();
    const res = db.prepare(
      `UPDATE task_export_logs SET import_status = 'imported', imported_at = datetime('now')
       WHERE task_id = ? AND lower(export_hash) = lower(?) AND import_status <> 'imported'`,
    ).run(taskId, exportHash);
    return Number(res.changes || 0);
  }

  listExportLogs(taskId: number): Array<{ id: number; export_file_path: string | null; export_hash: string; exported_at: string; imported_at: string | null; import_file_path: string | null; import_status: string }> {
    const db = getDatabase();
    return db.prepare('SELECT id, export_file_path, export_hash, exported_at, imported_at, import_file_path, import_status FROM task_export_logs WHERE task_id = ? ORDER BY id DESC').all(taskId) as Array<{ id: number; export_file_path: string | null; export_hash: string; exported_at: string; imported_at: string | null; import_file_path: string | null; import_status: string }>;
  }

  // ── P2-T4 CBR 相似案例检索 ────────────────────────────────────────────────

  /** 缓存：archived task feature vectors，key = cacheKey, value = {data, expireAt} */
  private _cbrCache: Map<string, { data: Array<{ taskId: number; taskName: string; taskCode: string; vec: Record<string, number>; summary: string }>; expireAt: number }> = new Map();

  /**
   * 从归档任务中检索 Top-N 最相似案例（基于过程参数欧氏距离）。
   * 结果缓存 5 分钟，相同 task_type 重复调用不重复加载 DB。
   */
  findSimilarArchivedTasks(taskId: number, topN = 3): Array<{
    task_id: number;
    task_name: string;
    task_code: string;
    distance: number;
    similarity: number;
    goal_summary: string;
  }> {
    const db = getDatabase();
    const CACHE_TTL = 5 * 60 * 1000; // 5 分钟

    // 1. 获取查询任务的特征向量
    const queryMetrics = db.prepare(
      "SELECT field_code, actual_value FROM task_process_metric_values WHERE task_id = ? AND actual_value IS NOT NULL"
    ).all(taskId) as Array<{ field_code: string; actual_value: number }>;
    const queryVec: Record<string, number> = {};
    for (const m of queryMetrics) {
      queryVec[m.field_code] = typeof m.actual_value === 'number' ? m.actual_value : parseFloat(String(m.actual_value));
    }

    if (Object.keys(queryVec).length === 0) {
      return []; // 无特征，无法检索
    }

    // 2. 读取当前任务类型 + 工艺（用于缓存分区 + B4 工艺隔离）
    const taskRow = db.prepare('SELECT task_type, process_code FROM analysis_tasks WHERE id = ?').get(taskId) as { task_type: string; process_code: string | null } | undefined;
    const taskType = taskRow?.task_type || 'all';
    // B4：按工艺隔离 CBR 召回——仅在同 process_code 内检索（null-safe，NULL 任务只配 NULL 归档）。
    const processCode = taskRow?.process_code ?? null;
    const cacheKey = taskType + '|' + (processCode ?? '');

    // 3. 检查缓存
    let archivedVecs = this._cbrCache.get(cacheKey);
    if (!archivedVecs || Date.now() > archivedVecs.expireAt) {
      // 加载所有归档任务的过程参数（B4：process_code IS ? 同工艺隔离，null-safe 比较）
      const archivedTasks = db.prepare(
        "SELECT id, task_name, task_code, target_summary FROM analysis_tasks WHERE task_status = 'archived' AND task_type = ? AND task_type <> 'scale_up_deduction' AND process_code IS ? AND id != ?"
      ).all(taskType, processCode, taskId) as Array<{ id: number; task_name: string; task_code: string; target_summary: string }>;

      const data: Array<{ taskId: number; taskName: string; taskCode: string; vec: Record<string, number>; summary: string }> = [];
      for (const at of archivedTasks) {
        const metrics = db.prepare(
          "SELECT field_code, actual_value FROM task_process_metric_values WHERE task_id = ? AND actual_value IS NOT NULL"
        ).all(at.id) as Array<{ field_code: string; actual_value: number }>;
        const vec: Record<string, number> = {};
        for (const m of metrics) {
          vec[m.field_code] = typeof m.actual_value === 'number' ? m.actual_value : parseFloat(String(m.actual_value));
        }
        if (Object.keys(vec).length > 0) {
          data.push({ taskId: at.id, taskName: at.task_name, taskCode: at.task_code, vec, summary: at.target_summary || '' });
        }
      }
      archivedVecs = { data, expireAt: Date.now() + CACHE_TTL };
      this._cbrCache.set(cacheKey, archivedVecs);
    }

    if (archivedVecs.data.length === 0) return [];

    // 4. 计算欧氏距离（只使用查询任务和候选任务共有的特征）
    const results: Array<{ task_id: number; task_name: string; task_code: string; distance: number; similarity: number; goal_summary: string }> = [];
    for (const candidate of archivedVecs.data) {
      const sharedKeys = Object.keys(queryVec).filter(k => k in candidate.vec);
      if (sharedKeys.length === 0) continue;
      let sumSq = 0;
      for (const k of sharedKeys) {
        const diff = (queryVec[k] || 0) - (candidate.vec[k] || 0);
        sumSq += diff * diff;
      }
      const distance = Math.sqrt(sumSq / sharedKeys.length); // 归一化到共有特征数量
      results.push({
        task_id: candidate.taskId,
        task_name: candidate.taskName,
        task_code: candidate.taskCode,
        distance: Math.round(distance * 10000) / 10000,
        similarity: Math.round((1 / (1 + distance)) * 10000) / 10000, // 转为 0-1 相似度
        goal_summary: candidate.summary,
      });
    }

    // 5. 按距离升序，取 Top-N
    results.sort((a, b) => a.distance - b.distance);
    return results.slice(0, topN);
  }

  /**
   * P5-2：提取任务的过程参数特征向量（{field_code: actual_value}）。
   * 复用 CBR 向量化逻辑（同一数据源：task_process_metric_values.actual_value）。
   * 供 few-shot-bank-service 在 validateEntry 时计算并存储到 distillation_corpus。
   */
  getTaskFeatureVector(taskId: number): Record<string, number> {
    const db = getDatabase();
    const metrics = db.prepare(
      "SELECT field_code, actual_value FROM task_process_metric_values WHERE task_id = ? AND actual_value IS NOT NULL"
    ).all(taskId) as Array<{ field_code: string; actual_value: number }>;
    const vec: Record<string, number> = {};
    for (const m of metrics) {
      const v = typeof m.actual_value === 'number' ? m.actual_value : parseFloat(String(m.actual_value));
      if (isFinite(v)) vec[m.field_code] = v;
    }
    return vec;
  }

  /**
   * B4：读取任务所属工艺代码（→ process_defs.process_code）。
   * 任务不存在返回 undefined（调用方据此决定是否启用工艺隔离）；存在但未分类返回 null。
   */
  getTaskProcessCode(taskId: number): string | null | undefined {
    const db = getDatabase();
    const row = db.prepare('SELECT process_code FROM analysis_tasks WHERE id = ?').get(taskId) as { process_code: string | null } | undefined;
    if (!row) return undefined;
    return row.process_code ?? null;
  }
}

export const taskRepository = new TaskRepository();
