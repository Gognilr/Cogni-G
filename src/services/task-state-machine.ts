import { makeLogger } from '../main/logger';
const log = makeLogger('Svc/machine');
import { TaskStatus } from '../shared/enums';
import { taskRepository } from '../repositories/task-repository';
import { auditRepository } from '../repositories/audit-repository';
import { AuditActionCode } from '../shared/enums';
import { Notification, BrowserWindow } from 'electron';
import { assertNoAssumedValues } from './runtime-mode-service';
import { getDatabase } from '../main/database';

export class TaskStateConflictError extends Error {
  readonly errorCode = 'STATE_CONFLICT';

  constructor(message: string) {
    super(message);
    this.name = 'TaskStateConflictError';
  }
}

export class TaskStateAuditError extends Error {
  readonly errorCode = 'AUDIT_WRITE_FAILED';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'TaskStateAuditError';
  }
}

export type ModelCallTerminalOutcome = 'succeeded' | 'failed' | 'cancelled';

export class TaskStateMachine {
  private transitions: Map<TaskStatus, TaskStatus[]> = new Map([
    [TaskStatus.DRAFT, [TaskStatus.READY_FOR_REVIEW]],
    [TaskStatus.READY_FOR_REVIEW, [TaskStatus.CALLING_MODEL, TaskStatus.AWAITING_OFFLINE_RESULT, TaskStatus.DRAFT]],
    [TaskStatus.CALLING_MODEL, [TaskStatus.RESULT_GENERATED, TaskStatus.ANALYSIS_FAILED, TaskStatus.READY_FOR_REVIEW]],
    [TaskStatus.AWAITING_OFFLINE_RESULT, [TaskStatus.AWAITING_EXPERT_DECISION, TaskStatus.READY_FOR_REVIEW]],
    [TaskStatus.ANALYSIS_FAILED, [TaskStatus.CALLING_MODEL, TaskStatus.READY_FOR_REVIEW]],
    [TaskStatus.RESULT_GENERATED, [TaskStatus.AWAITING_EXPERT_DECISION]],
    [TaskStatus.AWAITING_EXPERT_DECISION, [TaskStatus.DECISION_FINALIZED]],
    [TaskStatus.DECISION_FINALIZED, [TaskStatus.AWAITING_FEEDBACK]],
    [TaskStatus.AWAITING_FEEDBACK, [TaskStatus.FEEDBACK_COMPLETED]],
    // 2026-06-09：案例复盘改为可选——专家可直接归档（跳过复盘），也可发起复盘后再归档
    [TaskStatus.FEEDBACK_COMPLETED, [TaskStatus.REVIEWING, TaskStatus.ARCHIVED]],
    [TaskStatus.REVIEWING, [TaskStatus.REVIEW_COMPLETED]],
    [TaskStatus.REVIEW_COMPLETED, [TaskStatus.ARCHIVED]],
    // D-3 设计意图：归档≠永久删除，允许"复活"回草稿重新编辑；
    // 历史快照/反馈/审计日志均保留，不受影响。如需禁止复活请删除此行。
    [TaskStatus.ARCHIVED, [TaskStatus.DRAFT]],
  ]);

  canTransition(from: TaskStatus, to: TaskStatus): boolean {
    const allowed = this.transitions.get(from);
    return allowed ? allowed.includes(to) : false;
  }

  transition(taskId: number, toStatus: TaskStatus, operatorName: string): boolean {
    const db = getDatabase();
    let taskName = `任务#${taskId}`;
    let shouldNotify = false;
    const commit = db.transaction(() => {
      const task = taskRepository.getTaskById(taskId);
      if (!task) return false;
      if (!this.canTransition(task.task_status, toStatus)) return false;
      if (toStatus === TaskStatus.AWAITING_OFFLINE_RESULT && task.forced_routing_policy === 'local_only') {
        throw new Error('ROUTING_LOCAL_ONLY：仅本地任务不能转为离线导出');
      }
      taskName = task.task_name || task.task_code || taskName;

      // 高优先级2.7：转到 ready_for_review 时做数据完整性校验
      if (toStatus === TaskStatus.READY_FOR_REVIEW) {
        const validation = this.validateTaskForSubmission(taskId, task.task_type);
        if (!validation.passed) {
          throw new Error(`数据不完整无法提交：${validation.errors.join('；')}`);
        }
        // V6.0 A-01②/B1：任务在此刻数据已定型、即将进入分析管线（下一步 CALLING_MODEL），
        // 是"任务转正式"的收口点。生产模式下若关联了 ASSUMED/BLOCKED 血缘数据则阻断提交
        // （非生产模式原样放行，不影响既有回归行为）。
        assertNoAssumedValues(taskId);
      }

      // R6：以条件 UPDATE 原子提交。竞争者先完成迁移时，本次不得继续未读、通知或审计。
      const updated = taskRepository.compareAndSetTaskStatus(taskId, task.task_status, toStatus);
      if (!updated) {
        throw new TaskStateConflictError('任务状态已被其他操作更新，请刷新后重试');
      }

      // #12/#22：任务流转到「新中心」的落点时置未读（用户点开对应中心的该任务即清零）。
      // 决策中心落点：RESULT_GENERATED / AWAITING_EXPERT_DECISION（在线/离线/多模型三链路）；
      // 反馈中心落点：DECISION_FINALIZED。其余流转不影响未读。替代旧「队列完成强制跳转」打扰式交互。
      if (toStatus === TaskStatus.RESULT_GENERATED ||
          toStatus === TaskStatus.AWAITING_EXPERT_DECISION ||
          toStatus === TaskStatus.DECISION_FINALIZED) {
        try { taskRepository.setUnread(taskId, true); } catch { /* 未读标记失败不阻断流转 */ }
      }

      // 复活（archived → draft）：清理归档表残留行，避免被复活、正在重做的任务
      // 仍以旧快照被 trainFromArchived 计入 ML 训练。重新走完流程归档时会重新落最新行。
      if (task.task_status === TaskStatus.ARCHIVED && toStatus === TaskStatus.DRAFT) {
        try { taskRepository.removeArchivedRecord(taskId); } catch (err) {
          log.warn(`[TaskStateMachine] 复活清理归档行失败（忽略）: ${(err as Error).message}`);
        }
      }

      const actionMap: Record<string, AuditActionCode> = {
        [TaskStatus.CALLING_MODEL]: AuditActionCode.TASK_SUBMITTED,
        [TaskStatus.AWAITING_OFFLINE_RESULT]: AuditActionCode.OFFLINE_CDP_EXPORTED,
        [TaskStatus.DECISION_FINALIZED]: AuditActionCode.EXECUTION_VALUE_CONFIRMED,
        [TaskStatus.FEEDBACK_COMPLETED]: AuditActionCode.FEEDBACK_COMPLETED,
        [TaskStatus.REVIEWING]: AuditActionCode.REVIEW_STARTED,
        [TaskStatus.REVIEW_COMPLETED]: AuditActionCode.REVIEW_COMPLETED,
        [TaskStatus.ARCHIVED]: AuditActionCode.TASK_ARCHIVED,
      };

      // P1-01：每次合法状态迁移都必须有同事务审计。原 actionMap 保持既有业务语义，
      // 其余状态（尤其模型成功/失败终态）统一写 TASK_STATUS_CHANGED，禁止出现“有状态无证据”。
      const actionCode = actionMap[toStatus] || 'TASK_STATUS_CHANGED';
      try {
        auditRepository.writeAuditLog({
          action_code: actionCode,
          action_target_type: 'analysis_task',
          action_target_id: taskId,
          operator_name: operatorName,
          detail_json: JSON.stringify({ from: task.task_status, to: toStatus }),
        });
      } catch (error) {
        throw new TaskStateAuditError('任务状态审计写入失败，状态迁移已回滚', { cause: error });
      }

      shouldNotify = true;
      return true;
    });

    const transitioned = commit();
    // 桌面通知属于提交后副作用。transition 可能嵌套在 task.ts/workflowService 的外层事务中，
    // 因此延后一轮并重读持久状态：最外层回滚时不发送“幽灵成功/失败”通知。
    if (transitioned && shouldNotify) this.scheduleStateNotification(taskId, taskName, toStatus);
    return transitioned;
  }

  /**
   * P1-01：模型调用终态的唯一工作流。
   * 成功两跳与失败一跳均位于同一事务；重复回调幂等，并发改态则稳定返回 STATE_CONFLICT。
   */
  finalizeModelCall(taskId: number, outcome: ModelCallTerminalOutcome, operatorName: string): {
    changed: boolean;
    status: TaskStatus;
  } {
    const db = getDatabase();
    const finalize = db.transaction(() => {
      const current = taskRepository.getTaskById(taskId);
      if (!current) throw new TaskStateConflictError('任务不存在或已被删除');

      if (outcome === 'cancelled') {
        if(current.task_status===TaskStatus.READY_FOR_REVIEW) return {changed:false,status:TaskStatus.READY_FOR_REVIEW};
        if(current.task_status!==TaskStatus.CALLING_MODEL || !taskRepository.compareAndSetTaskStatus(taskId,TaskStatus.CALLING_MODEL,TaskStatus.READY_FOR_REVIEW))
          throw new TaskStateConflictError('取消分析时状态冲突');
        auditRepository.writeAuditLog({action_code:'MODEL_CALL_CANCELLED',action_target_type:'analysis_task',action_target_id:taskId,operator_name:operatorName,
          detail_json:JSON.stringify({reason_code:'OUTBOUND_PREVIEW_NOT_CONFIRMED',from_status:TaskStatus.CALLING_MODEL,to_status:TaskStatus.READY_FOR_REVIEW})});
        return {changed:true,status:TaskStatus.READY_FOR_REVIEW};
      }
      if (outcome === 'succeeded') {
        if (current.task_status === TaskStatus.AWAITING_EXPERT_DECISION) {
          return { changed: false, status: TaskStatus.AWAITING_EXPERT_DECISION };
        }
        if (current.task_status === TaskStatus.RESULT_GENERATED) {
          if (!this.transition(taskId, TaskStatus.AWAITING_EXPERT_DECISION, operatorName)) {
            throw new TaskStateConflictError('模型成功收尾状态冲突');
          }
          return { changed: true, status: TaskStatus.AWAITING_EXPERT_DECISION };
        }
        if (current.task_status !== TaskStatus.CALLING_MODEL) {
          throw new TaskStateConflictError(`模型成功收尾要求 calling_model，当前为 ${current.task_status}`);
        }
        if (!this.transition(taskId, TaskStatus.RESULT_GENERATED, operatorName) ||
            !this.transition(taskId, TaskStatus.AWAITING_EXPERT_DECISION, operatorName)) {
          throw new TaskStateConflictError('模型成功收尾状态冲突');
        }
        return { changed: true, status: TaskStatus.AWAITING_EXPERT_DECISION };
      }

      if (current.task_status === TaskStatus.ANALYSIS_FAILED) {
        return { changed: false, status: TaskStatus.ANALYSIS_FAILED };
      }
      if (current.task_status !== TaskStatus.CALLING_MODEL) {
        throw new TaskStateConflictError(`模型失败收尾要求 calling_model，当前为 ${current.task_status}`);
      }
      if (!this.transition(taskId, TaskStatus.ANALYSIS_FAILED, operatorName)) {
        throw new TaskStateConflictError('模型失败收尾状态冲突');
      }
      return { changed: true, status: TaskStatus.ANALYSIS_FAILED };
    });
    return finalize();
  }

  private scheduleStateNotification(taskId: number, taskName: string, toStatus: TaskStatus): void {
    queueMicrotask(() => {
      try {
        const persisted = taskRepository.getTaskById(taskId);
        const committed = persisted?.task_status === toStatus ||
          (toStatus === TaskStatus.RESULT_GENERATED &&
           persisted?.task_status === TaskStatus.AWAITING_EXPERT_DECISION);
        if (committed) this.sendStateNotification(taskName, toStatus);
      } catch (error) {
        log.warn(`[TaskStateMachine] 提交通知确认失败: ${(error as Error).message}`);
      }
    });
  }

  /**
   * 桌面通知（OS 级）：仅限后台异步事件。
   * - RESULT_GENERATED：模型分析完成（用户可能已离开界面）
   * - ANALYSIS_FAILED：分析失败（同上，需要唤醒用户关注）
   * 其余状态（DECISION_FINALIZED / REVIEW_COMPLETED / ARCHIVED）均为用户主动操作，
   * 应用内 Toast 已提供反馈，不再叠加 OS 级通知。
   */
  /**
   * 桌面通知设计原则：
   * 只在用户可能不盯着屏幕的「后台异步事件」发通知。
   * 用户主动操作（决策、复盘、归档）时应用内 Toast 已足够，不重复弹 OS 级提示。
   */
  private sendStateNotification(taskName: string, toStatus: TaskStatus): void {
    const notifyMap: Partial<Record<TaskStatus, { title: string; body: string }>> = {
      // 模型调用是后台异步任务，用户可能已切换到其他程序 → 需要 OS 级唤醒
      [TaskStatus.RESULT_GENERATED]: {
        title: '✅ 模型分析完成',
        body: `「${taskName}」已生成建议，请进行专家决策`,
      },
      [TaskStatus.ANALYSIS_FAILED]: {
        title: '❌ 模型分析失败',
        body: `「${taskName}」分析失败，请检查配置后重试`,
      },
      // decision_finalized / review_completed / archived：
      // 用户正在主动操作，应用内 Toast 已给出反馈，不再叠加桌面通知。
    };

    const notify = notifyMap[toStatus];
    if (!notify) return;

    try {
      // 在事务提交确认之后读取，不依赖 UI 缓存。缺行沿用开启；坏值、读失败均不通知。
      const preference = getDatabase().prepare(
        "SELECT setting_value FROM app_settings WHERE setting_key = 'desktop_notifications'"
      ).get() as { setting_value: string } | undefined;
      if (preference && preference.setting_value !== '1') return;
      if (Notification.isSupported()) {
        new Notification({
          title: notify.title,
          body: notify.body,
          silent: false,
        }).show();
      }
    } catch (err) {
      // 通知发送失败不影响主流程
      log.warn(`[TaskStateMachine] 桌面通知发送失败: ${(err as Error).message}`);
    }

    // #8：后台异步事件完成（云端返回/分析完成或失败）时，让任务栏图标闪烁吸引注意。
    //   · 窗口未聚焦（最小化/在后台）：持续闪烁，直到用户聚焦窗口才停（once('focus')）。
    //   · 窗口已在前台：闪一下即止（短暂提示，避免无意义长闪）。
    this.flashWindowForAttention();
  }

  /** #8 任务栏闪烁提示（仅 Windows/Linux 有视觉效果；macOS dock 弹跳，无害） */
  private flashWindowForAttention(): void {
    try {
      const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed());
      if (!win) return;
      if (win.isFocused()) {
        // 已在前台：闪一下即停
        win.flashFrame(true);
        setTimeout(() => { try { if (!win.isDestroyed()) win.flashFrame(false); } catch { /* ignore */ } }, 1500);
      } else {
        // 后台/最小化：持续闪烁，用户聚焦窗口时停
        win.flashFrame(true);
        win.once('focus', () => { try { if (!win.isDestroyed()) win.flashFrame(false); } catch { /* ignore */ } });
      }
    } catch (err) {
      log.warn(`[TaskStateMachine] 任务栏闪烁失败: ${(err as Error).message}`);
    }
  }

  /**
   * 高优先级2.7：数据完整性校验
   * 不同任务类型有不同必填项，提交前需校验避免API额度浪费
   */
  private validateTaskForSubmission(taskId: number, taskType: string): { passed: boolean; errors: string[] } {
    const errors: string[] = [];
    try {
      const { processRepository } = require('../repositories/process-repository');
      const detail = processRepository.getTaskDetail(taskId);
      if (!detail) {
        return { passed: false, errors: ['任务数据加载失败'] };
      }
      const hasRaw = (detail.raw_materials || []).length > 0;
      const hasProcess = (detail.device_areas || []).length > 0 &&
        (detail.process_metric_values || []).filter((v: { actual_value: number | null }) => v.actual_value != null).length > 0;
      const hasStage = (detail.stage_result_values || []).filter((v: { current_value_number: number | null }) => v.current_value_number != null).length > 0;
      const products: {
        target_value_number: number | null;
        current_value_number: number | null;
        actual_value_number: number | null;
      }[] = detail.product_result_values || [];
      const hasProductTarget = products.some((v) => v.target_value_number != null);
      // 编辑器把本轮观察保存在 current，文件交接也可带独立的 actual 实测列；目标值不是证据。
      const hasProductObservation = products.some((v) =>
        Number.isFinite(v.current_value_number) || Number.isFinite(v.actual_value_number));
      // 工艺反推等任务 process_metric_values 可能为空；同时检查原料检验指标外发标记，
      // 确保 source 节点的 is_external_send 也能满足"至少一个字段允许外发"的通用校验
      const hasExternalSend = (detail.process_metric_values || []).some((v: { is_external_send: number }) => v.is_external_send === 1) ||
        (detail.raw_material_metrics || []).some((v: { is_external_send: number }) => v.is_external_send === 1);
      // 按任务类型校验必填项
      switch (taskType) {
        case 'target_achievement':
          if (!hasRaw) errors.push('原料条件未录入');
          if (!hasProcess) errors.push('工艺参数未录入');
          if (!hasProductTarget) errors.push('成品质量目标值未录入');
          break;
        case 'current_optimization':
          if (!hasProcess) errors.push('工艺参数未录入（必填，需含实际值）');
          break;
        case 'raw_material_reverse':
          if (!hasProcess) errors.push('工艺参数未录入（固定工艺条件）');
          if (!hasProductTarget) errors.push('目标产品质量未录入');
          break;
        case 'process_reverse':
          if (!hasRaw) errors.push('原料条件未录入（固定原料）');
          if (!hasProductTarget) errors.push('目标产品质量未录入');
          break;
        case 'scale_up_deduction': {
          // V6.8 S4-2a：放大推演任务的数值是建任务时由基准任务经已确认映射换算来的；四层里至少要有一个数值，
          // 否则等于拿一张空表去问大模型。判据与前端 _computeSubmissionReadiness 同口径（「前后端就绪一致」门逐夹具比对）。
          const hasNumericBasis =
            (detail.process_metric_values || []).some((v: { actual_value: number | null }) => v.actual_value != null) ||
            (detail.raw_material_metrics || []).some((v: { value_number: number | null }) => v.value_number != null) ||
            (detail.product_result_values || []).some((v: { actual_value_number: number | null }) => v.actual_value_number != null) ||
            hasStage;
          if (!hasNumericBasis) errors.push('没有任何放大基准数值（任务不是由放大推演页建出，或基准值已被清空）');
          break;
        }
        case 'review_diagnosis':
          if (!hasProcess) errors.push('工艺参数未录入（需含实测值）');
          if (!hasProductObservation) errors.push('成品质量未录入（需含实测值）');
          if (!hasStage) errors.push('中间检测结果未录入');
          break;
      }
      // 只对不可变的任务级本地锁开放零外发入口。队列与传输末端仍须逐次核对回环。
      if (!hasExternalSend && detail.task?.forced_routing_policy !== 'local_only') {
        errors.push('没有任何字段勾选"允许外发"，将无法获得有效分析结果');
      }
    } catch (err) {
      errors.push(`数据校验异常: ${(err as Error).message}`);
    }
    return { passed: errors.length === 0, errors };
  }
}

export const taskStateMachine = new TaskStateMachine();
