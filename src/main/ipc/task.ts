import { saveTaskNoteReceipt } from '../../services/local-knowledge-provenance';
import { readClosedReport } from '../../services/closed-task-report';
import { reportEvidenceService } from '../../services/report-evidence-service';
import { taskFileConflictSummary } from '../../services/task-file-evidence-snapshot-service';
import { makeLogger } from '../logger';
const log = makeLogger('IPC/Task');
import { ipcMain } from 'electron';
import { IpcContext, getSessionEndSignal } from '../ipc-context';
import { DecisionResultBinding } from '../../services/decision-result-binding';
import { getDatabase } from '../database';
import { taskRepository } from '../../repositories/task-repository';
import { cycleRepository } from '../../repositories/cycle-repository';
import { processRepository } from '../../repositories/process-repository';
import { recommendationRepository } from '../../repositories/recommendation-repository';
import { taskStateMachine } from '../../services/task-state-machine';
import { auditRepository } from '../../repositories/audit-repository';
import { capabilityManager, CapabilityError, CapabilityExpiredError } from '../ipc-capabilities';
import { consumeCapabilityOrErr } from '../ipc-capability-guard';
import { ipcErr, IPC_ERROR_CODES } from '../ipc-result';
import { ipcOk } from '../ipc-result';
import { assertTaskInputsWritable, TaskInputsFrozenError } from '../../shared/task-input-lifecycle';
import { guardIpc } from '../ipc-failure-reason';
import { parseIpcInput } from '../ipc-policy';
import { z } from 'zod';
import crypto from 'crypto';
import { semanticHashRef } from '../../shared/contracts/canonical-hash';
import { ruleEngineService } from '../../services/rule-engine-service';
import { taskContextBuilder } from '../../services/task-context-builder';
import { runManifestService } from '../../services/run-manifest-service';
import { stableContentSha256, workflowService } from '../../services/workflow-service';
import { productionBatchTaskService } from '../../services/production-batch-task-service';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
import { taskImportHandoffService } from '../../services/task-import-handoff-service';
import { taskBindingCorrections, reanalyseBindingCorrection } from '../../services/binding-correction-service';
import { isProductionMode } from '../../services/runtime-mode-service';
import { TaskType, ConfidentialityLevel } from '../../shared/enums';
import { callingInterruptionReason } from '../../services/calling-model-watchdog';
import { admitRestoredCandidates, assertWritableNow, type SecondRuleDecision } from '../../services/outbound/restored-recommendation-admission';
import { processOutboundCompletion } from '../../services/outbound/outbound-completion-processor';
import { readOfflineRestorationSnapshot, type OfflineRestorationSnapshot } from '../../services/outbound/offline-restoration-snapshot';
import { graphRecommendationPhysics } from '../../services/outbound/graph-recommendation-physics';
import { restoreOutboundIdentityPayload } from '../../services/outbound/outbound-identity-projection';
import { contextRetrievalService } from '../../services/context-retrieval-service';
import { graphRagService } from '../../services/graph-rag-service';
import { generateLocalEngineReport } from '../../services/local-engine-report-service';
import { inspectCdprForInPlaceCommit, recordCdprRouteReceipt } from '../../services/summary-table-profiler';

export function registerTaskHandlers(ctx: IpcContext): void {

  // P0 越权修复：服务端权威操作者名（绝不信任渲染进程传入的 operatorName，
  // 否则审计链 / 状态机归属可被伪造）。
  const opName = (fallback?: string): string => {
    try { return ctx.currentUser().display_name; } catch { return fallback || '系统'; }
  };

  // Q191：用服务端查到的工艺与当下开放的真实周期作最终检查。
  // 旧任务只读时保留已结束周期；只有主动写关联时才执行新选择约束。
  const checkTaskCycle = (processCode: string, cycleId: unknown, hours: unknown) => {
    if (hours != null && (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0)) {
      return ipcErr('INVALID_PARAM', '周期内时长必须是非负数');
    }
    if (cycleId === null) {
      return hours == null ? null : ipcErr('INVALID_PARAM', '必须先选择周期再填写周期内时长');
    }
    if (!processCode || typeof cycleId !== 'number' || !Number.isSafeInteger(cycleId) || cycleId <= 0) {
      return ipcErr('TASK_CYCLE_UNAVAILABLE', '所选周期不可用，请按工艺重新选择或不关联');
    }
    try {
      cycleRepository.assertTaskCycleScope(ctx.currentUser(), processCode);
      if (!cycleRepository.isTaskCycleSelectable(processCode, cycleId)) {
        return ipcErr('TASK_CYCLE_UNAVAILABLE', '所选周期不可用，请按工艺重新选择或不关联');
      }
      return null;
    } catch (error) {
      return ipcErr((error as { errorCode?: string }).errorCode || 'TASK_CYCLE_UNAVAILABLE',
        '无法核实所选周期，请刷新后重试');
    }
  };

  ipcMain.handle('task:create', (_event, params) => {
    // W-33 / P0-#2：归属一律服务端权威——creator_user_id 取当前用户 id（稳定主键），
    // creator_name 取 display_name 作展示标签。绝不信任渲染进程传入的归属值。
    const cu = (() => { try { return ctx.currentUser(); } catch { return null; } })();
    const productionBatchId = typeof params?.production_batch_id === 'string'
      ? params.production_batch_id.trim()
      : '';
    const productionMode = isProductionMode(getDatabase());
    if (productionBatchId) {
      if (!cu) return ipcErr('UNAUTHORIZED', '未认证，请先登录');
      try {
        ctx.assertEntityAccess('production_batch', productionBatchId, 'execute');
      } catch (error) {
        return ipcErr((error as { errorCode?: string }).errorCode || 'ENTITY_ACCESS_DENIED', (error as Error).message);
      }
      if (productionMode) {
        return ipcErr(
          'PRODUCTION_BATCH_TASK_CONTROLLED_PATH_REQUIRED',
          '生产模式下必须通过受控的“从生产批次创建任务”入口生成上下文、血缘并显式分派责任人/执行人',
        );
      }
    } else if (productionMode) {
      if (!cu) return ipcErr('UNAUTHORIZED', '未认证，请先登录');
      const processCode = typeof params?.process_code === 'string' ? params.process_code.trim() : '';
      if (!processCode) {
        return ipcErr('PRODUCTION_PROCESS_REQUIRED', '正式数据模式创建文件来源任务必须指定工艺');
      }
      try {
        productionBatchAccessService.assertProcessScope(cu, processCode);
        params = { ...params, process_code: processCode };
      } catch (error) {
        return ipcErr((error as { errorCode?: string }).errorCode || 'ENTITY_ACCESS_DENIED', (error as Error).message);
      }
    }
    if (cu && params) {
      params = { ...params, creator_user_id: cu.id, creator_name: params.creator_name || cu.display_name };
    }
    // business_at 只供合成工厂/内部历史导入使用，不能由渲染进程伪造历史日期。
    if (params && typeof params === 'object' && Object.prototype.hasOwnProperty.call(params, 'business_at')) {
      const { business_at: _businessAt, ...safeParams } = params;
      params = safeParams;
    }
    if (params && (params.cycle_id != null || params.cycle_phase_hours != null)) {
      if (!cu) return ipcErr('UNAUTHORIZED', '未认证，请先登录');
      const processCode = typeof params.process_code === 'string' ? params.process_code.trim() : '';
      // 复核与创建在同一写事务内，不把选择之后已结束/撤权的周期静默降为未选。
      return getDatabase().transaction(() => {
        const denied = checkTaskCycle(processCode, params.cycle_id ?? null, params.cycle_phase_hours);
        if (denied) return denied;
        return taskRepository.createTask({ ...params, process_code: processCode });
      }).immediate();
    }
    return taskRepository.createTask(params);
  });

  // V6.8 B5：导入完成页把回执交给任务；责任人与操作者身份只取主进程会话。
  ipcMain.handle('task:handoffImportedReceipt', (_event, raw: unknown) => {
    const parsed = parseIpcInput(z.object({
      batch_id: z.number().int().positive(),
      process_code: z.string().trim().min(1).max(64),
      mode: z.enum(['create', 'attach']),
      task_id: z.number().int().positive().optional(),
      analysis_purpose: z.string().trim().min(1).max(1000),
      // V6.8 S3-6：证据时段（缺省 = 末段稳态时段，找不到退回整份文件）
      window_mode: z.enum(['auto', 'whole_file']).optional(),
      expected_prepared_sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    }).strict(), raw);
    if (!parsed.ok) return parsed.result;
    let actor: ReturnType<typeof ctx.currentUser>;
    try { actor = ctx.currentUser(); }
    catch (error) { return ipcErr('UNAUTHORIZED', (error as Error).message); }
    try {
      productionBatchAccessService.assertImportBatch(actor, parsed.data.batch_id);
      productionBatchAccessService.assertProcessScope(actor, parsed.data.process_code);
      if (parsed.data.mode === 'attach') {
        if (!parsed.data.task_id) return ipcErr('B5_INVALID_INPUT', '请先选择要补入的任务');
        ctx.assertEntityAccess('task', parsed.data.task_id, 'write');
      } else if (parsed.data.task_id !== undefined) {
        return ipcErr('B5_INVALID_INPUT', '新建任务请求不应携带已有任务编号');
      }
      const preview = taskImportHandoffService.previewEvidenceWindow(parsed.data.batch_id, parsed.data.process_code, parsed.data.window_mode, actor.id);
      if (preview && !parsed.data.expected_prepared_sha256) return ipcErr('I4_PREVIEW_REQUIRED', '请先预览证据时段，再提交任务');
      const result = taskImportHandoffService.handoff({
        ...parsed.data,
        actor: { user_id: actor.id, name: actor.display_name || actor.username },
      });
      // 幂等回放可能指向此前创建的任务，返回前再按当前会话核实可见性。
      ctx.assertEntityAccess('task', result.task_id, 'read');
      return ipcOk(result);
    } catch (error) {
      return ipcErr((error as { errorCode?: string }).errorCode || 'TASK_IMPORT_HANDOFF_FAILED', (error as Error).message);
    }
  });

  // V6.8 S3-6：建任务卡的证据时段预览（只读，不写库）；回执与工艺鉴权与交接同口径。
  ipcMain.handle('task:previewImportWindow', (_event, raw: unknown) => {
    const parsed = parseIpcInput(z.object({
      batch_id: z.number().int().positive(),
      process_code: z.string().trim().min(1).max(64),
      window_mode: z.enum(['auto', 'whole_file']).optional(),
    }).strict(), raw);
    if (!parsed.ok) return parsed.result;
    let actor: ReturnType<typeof ctx.currentUser>;
    try { actor = ctx.currentUser(); }
    catch (error) { return ipcErr('UNAUTHORIZED', (error as Error).message); }
    try {
      productionBatchAccessService.assertImportBatch(actor, parsed.data.batch_id);
      productionBatchAccessService.assertProcessScope(actor, parsed.data.process_code);
      return ipcOk(taskImportHandoffService.previewEvidenceWindow(
        parsed.data.batch_id, parsed.data.process_code, parsed.data.window_mode, actor.id,
      ));
    } catch (error) {
      return ipcErr((error as { errorCode?: string }).errorCode || 'TASK_IMPORT_WINDOW_PREVIEW_FAILED', (error as Error).message);
    }
  });

  // V6.0 F3：仅将已由 F2 确认的生产批次装配为任务；用户归属始终取服务端会话。
  ipcMain.handle('task:createFromProductionBatch', (_event, raw: unknown) => {
    // U4（TC64-TASK-CREATE）：生产批次路径的 task_type/confidentiality_level/forced_routing_policy
    // 此前根本没在 schema 里——不是服务端不接受用户选择，是渲染层想传都传不进来。
    // 三项均可选，缺省时 service 侧仍回退到既有写死值（当前优化 / 普通 / 跟随全局），
    // 不改变旧调用方（如脚本、测试夹具不传这三项）的行为。
    const parsed = parseIpcInput(z.object({
      batch_id: z.string().trim().min(1).max(128),
      task_name: z.string().trim().min(1).max(200).optional(),
      target_summary: z.string().trim().max(4000).optional(),
      idempotency_key: z.string().trim().min(8).max(128).optional(),
      responsible_user_id: z.number().int().positive(),
      executor_user_id: z.number().int().positive(),
      // V6.8 S4-2a：放大推演类型只能由放大页发起，从这里手工指定一律拒收（createTask 另有一道兜底）。
      task_type: z.nativeEnum(TaskType).refine(type => type !== TaskType.SCALE_UP_DEDUCTION, '放大推演任务只能从放大推演页发起').optional(),
      confidentiality_level: z.nativeEnum(ConfidentialityLevel).optional(),
      forced_routing_policy: z.enum(['cloud_only', 'local_only', 'hybrid']).nullable().optional(),
    }), raw);
    if (!parsed.ok) return parsed.result;
    let currentUser: ReturnType<typeof ctx.currentUser>;
    try { currentUser = ctx.currentUser(); }
    catch (error) { return ipcErr('UNAUTHORIZED', (error as Error).message); }
    try {
      ctx.assertEntityAccess('production_batch', parsed.data.batch_id, 'execute');
      const result = productionBatchTaskService.create({
        ...parsed.data,
        creator_name: currentUser.display_name || currentUser.username,
        creator_user_id: currentUser.id,
        // D1：快照发布者身份要过资源级授权，角色只能由主进程会话给出。
        creator_role: currentUser.role === 'admin' ? 'admin' : 'operator',
      });
      return ipcOk(result);
    } catch (error) {
      return ipcErr('PRODUCTION_BATCH_TASK_CREATE_FAILED', (error as Error).message);
    }
  });

  // T1：创建前摘要必须由服务端按已确认批次与最高置信度过程窗派生；renderer 只允许编辑
  // 已派生的默认任务名称/目标摘要，不能自报字段数、来源回执或过程窗。
  ipcMain.handle('task:previewFromProductionBatch', (_event, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ batch_id: z.string().trim().min(1).max(128) }), raw);
    if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); }
    catch (error) { return ipcErr('UNAUTHORIZED', (error as Error).message); }
    try {
      ctx.assertEntityAccess('production_batch', parsed.data.batch_id, 'read');
      return ipcOk(productionBatchTaskService.preview(parsed.data));
    } catch (error) {
      return ipcErr('PRODUCTION_BATCH_TASK_PREVIEW_FAILED', (error as Error).message);
    }
  });

  ipcMain.handle('task:list', (_event, params) => {
    // V6.1 R3：operator 可见自己创建、负责或执行的任务；admin 看全部。
    const cu = (() => { try { return ctx.currentUser(); } catch { return null; } })();
    if (cu && cu.role === 'operator') {
      const result = taskRepository.listTasks({ ...(params || {}), creator_user_id: undefined, access_user_id: cu.id });
      return { ...result, tasks: result.tasks.map(task => ({ ...task, interruption_reason: task.task_status === 'analysis_failed' ? callingInterruptionReason(getDatabase(), task.id) : null })) };
    }
    const result = taskRepository.listTasks(params);
    return { ...result, tasks: result.tasks.map(task => ({ ...task, interruption_reason: task.task_status === 'analysis_failed' ? callingInterruptionReason(getDatabase(), task.id) : null })) };
  });

  ipcMain.handle('task:getById', (_event, taskId: number) => {
    ctx.assertTaskAccess(taskId); // P0：operator 仅可读自己的任务
    return taskRepository.getTaskById(taskId);
  });


  ipcMain.handle('task:update', (_event, taskId: number, updates: Record<string, unknown>) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertTaskAccess(taskId); // P0：operator 仅可改自己的任务
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) throw new Error('updates 必须是对象');
    // 状态机闸：task_status 的变更必须走 task:transition（含 canTransition 合法性校验、
    // ready_for_review 数据完整性校验、审计日志、桌面通知）。task:update 是通用属性更新通道，
    // 若放行 task_status 即可绕过整个状态机（如 draft 直接跳 archived、反向回退等）。
    // 这里剥离 task_status 并告警，使「状态机是唯一状态源」的约束在服务端成立。
    if ('task_status' in updates || 'analysis_completed_at' in updates) {
      log.warn(`[task:update] 已忽略服务端状态字段（taskId=${taskId}）：状态和完成时间由任务流转登记`);
      const { task_status: _ignored, analysis_completed_at: _ignoredCompletion, ...rest } = updates;
      updates = rest;
    }
    if ('cycle_id' in updates || 'cycle_phase_hours' in updates) {
      const db = getDatabase();
      return db.transaction(() => {
        try {
          ctx.assertEntityAccess('task', taskId, 'write');
          assertTaskInputsWritable(db, taskId);
        } catch (error) {
          return ipcErr((error as { errorCode?: string }).errorCode || 'ENTITY_ACCESS_DENIED',
            '当前任务不能修改周期关联');
        }
        const current = db.prepare('SELECT process_code,cycle_id,cycle_phase_hours FROM analysis_tasks WHERE id=?')
          .get(taskId) as { process_code: string | null; cycle_id: number | null; cycle_phase_hours: number | null };
        const id = 'cycle_id' in updates ? updates.cycle_id : current.cycle_id;
        // 改选或取消关联不能继承上一周期的相位。工艺取数据库值，不取请求里的 process_code。
        const hours = 'cycle_phase_hours' in updates ? updates.cycle_phase_hours
          : id === current.cycle_id ? current.cycle_phase_hours : null;
        const code = current.process_code?.trim() || '';
        if (id === null && current.cycle_id !== null) {
          try {
            if (!code) return ipcErr('TASK_CYCLE_UNAVAILABLE', '无法核实任务工艺');
            cycleRepository.assertTaskCycleScope(ctx.currentUser(), code);
          } catch {
            return ipcErr('ENTITY_ACCESS_DENIED', '无法核实任务工艺权限');
          }
        }
        const denied = checkTaskCycle(code, id, hours);
        if (denied) return denied;
        return taskRepository.updateTask(taskId, { ...updates, cycle_id: id as number | null,
          cycle_phase_hours: (hours ?? null) as number | null });
      }).immediate();
    }
    return taskRepository.updateTask(taskId, updates);
  });

  ipcMain.handle('task:delete', (_event, taskId: number, capabilityToken?: string) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertTaskAccess(taskId); // P0：operator 仅可删自己的任务
    // T4 Capability 强制验证（B-4：统一守卫）
    const capErr = consumeCapabilityOrErr(capabilityToken, 'task:delete', { targetType: 'analysis_task', targetId: taskId });
    if (capErr) return capErr;
    return taskRepository.deleteTask(taskId);
  });

  ipcMain.handle('task:clone', (_event, taskId: number, creatorName: string) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertTaskAccess(taskId); // P0：operator 仅可克隆自己的任务
    // P0 / P0-#2：克隆出的新任务归属服务端权威操作者（user_id 主键 + display_name 展示）
    const cu = (() => { try { return ctx.currentUser(); } catch { return null; } })();
    return taskRepository.cloneTask(taskId, opName(creatorName), cu?.id ?? null);
  });

  ipcMain.handle('task:transition', (_event, taskId: number, toStatus: string, _operatorName: string,
    options?: { expected_status?: string; idempotency_key?: string }) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertNonEmptyString(toStatus, 'toStatus');
    ctx.assertTaskAccess(taskId); // P0：operator 仅可流转自己的任务
    const operatorName = opName(_operatorName); // P0：服务端权威操作者，防审计伪造
    const expectedStatus = options?.expected_status == null ? null : String(options.expected_status);
    const idempotencyKey = options?.idempotency_key == null ? null : String(options.idempotency_key).trim();
    if (options && !idempotencyKey) throw Object.assign(new Error('idempotency_key 不能为空'), { errorCode: 'INVALID_PARAM' });
    const transitionContent = { task_id: taskId, to_status: toStatus, expected_status: expectedStatus, actor_user_id: ctx.currentUser().id };
    const contentHash = stableContentSha256(transitionContent);
    const executeTransition = (): unknown => {
      const current = taskRepository.getTaskById(taskId);
      if (!current) throw Object.assign(new Error('任务不存在'), { errorCode: 'NOT_FOUND' });
      if (idempotencyKey) {
        const prior = getDatabase().prepare(`SELECT content_sha256 FROM workflow_action_logs
          WHERE entity_type='task' AND entity_id=? AND action='task_transition' AND note=? ORDER BY id DESC LIMIT 1`)
          .get(taskId, idempotencyKey) as { content_sha256: string | null } | undefined;
        if (prior) {
          if (prior.content_sha256 !== contentHash) throw Object.assign(new Error('同一幂等键对应不同状态迁移'), { errorCode: 'IDEMPOTENCY_CONFLICT' });
          if (current.task_status !== toStatus) {
            // 旧记录只证明当时执行过；任务已进入其他阶段时，不能把旧回执当作本次成功。
            throw Object.assign(new Error('任务已不在该次迁移的目标状态，请刷新后按当前状态操作'), { errorCode: 'STATE_CONFLICT' });
          }
          return true;
        }
      }
      // 归档在产品里是结案。历史状态机的「复活」不让旧结果失效，业务入口只能克隆新任务后再编辑。
      if (current.task_status === 'archived' && toStatus === 'draft') throw new TaskInputsFrozenError();
      if (expectedStatus !== null && current.task_status !== expectedStatus) {
        throw Object.assign(new Error(`任务状态已由 ${expectedStatus} 变为 ${current.task_status}`), { errorCode: 'STATE_CONFLICT' });
      }
      // Only the feedback workflow may create this transition and its associated receipt.
      // Exact replays already returned above; the internal state-machine edge remains legal.
      if (toStatus === 'feedback_completed') {
        throw Object.assign(new Error('请通过执行反馈提交记录，不能单独完成反馈状态'), { errorCode: 'WORKFLOW_REQUIRED' });
      }
      let result: unknown;
      const update = () => {
        result = taskStateMachine.transition(taskId, toStatus as any, operatorName);
        if (!result) throw Object.assign(new Error(`任务状态 ${current.task_status} 不允许迁移到 ${toStatus}`), { errorCode: 'STATE_CONFLICT' });
        if (toStatus === 'archived') {
          const archived = taskRepository.archiveTask(taskId, operatorName, true);
          if (!archived.success) throw new Error(archived.error || '归档落库失败');
        }
      };
      if (idempotencyKey) {
        const user = ctx.currentUser();
        workflowService.transition({
          entityType: 'task', entityId: taskId, action: 'task_transition',
          fromStatus: current.task_status, toStatus, actor: { userId: user.id, name: operatorName, role: user.role },
          note: idempotencyKey, content: transitionContent, update,
        });
      } else {
        getDatabase().transaction(update)();
      }
      return result;
    };
    return executeTransition();
  });

  // #12/#22：清除/设置任务未读标志（前端点开决策/反馈中心的任务时清零）。
  ipcMain.handle('task:setUnread', (_event, taskId: number, unread: boolean) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertTaskAccess(taskId);
    taskRepository.setUnread(taskId, !!unread);
    return true;
  });


  ipcMain.handle('task:softArchive', (_event, taskId: number) => {
    ctx.assertTaskAccess(taskId); // P0：operator 仅可软归档自己的任务
    return taskRepository.softArchiveTask(taskId);
  });

  ipcMain.handle('task:restoreArchived', (_event, taskId: number) => {
    ctx.assertTaskAccess(taskId); // P0：operator 仅可恢复自己的任务
    return taskRepository.restoreArchivedTask(taskId);
  });

  ipcMain.handle('task:listSoftArchived', (_event, params: any) => {
    // V6.1 R3：operator 可见自己创建、负责或执行的软归档任务。
    const cu = (() => { try { return ctx.currentUser(); } catch { return null; } })();
    const p = { ...(params || {}) };
    if (cu && cu.role === 'operator') {
      p.creator_user_id = undefined;
      p.access_user_id = cu.id;
    }
    return taskRepository.listSoftArchivedTasks(p);
  });

  /**
   * V6.7 J76：彻底删除的连带范围预检。**只读**，不改任何行。
   * 给确认弹层用——在按下按钮之前把「将连带永久删除：N 行预测台账…」摆出来。
   */
  ipcMain.handle('task:previewDeleteImpact', (_event, raw: unknown) => guardIpc(() => {
    const parsed = parseIpcInput(z.object({ task_id: z.number().int().positive() }), raw);
    if (!parsed.ok) return parsed.result;
    ctx.assertTaskAccess(parsed.data.task_id);   // P0：operator 仅可预估自己的任务
    return ipcOk(taskRepository.previewDeleteImpact(parsed.data.task_id));
  }, '无法预估删除影响'));

  ipcMain.handle('task:deleteWithCascade', (_event, taskId: number, capabilityToken?: string) => guardIpc(() => {
    // ⚠ V6.7 J76：整段包在 guardIpc 里，是**结构性**修法而不是加个 try。
    // 原实现里 assertPositiveInt / assertTaskAccess / better-sqlite3 的异常都会直接
    // 跨过 IPC 边界，渲染层 catch 到的是
    //   `Error invoking remote method 'task:deleteWithCascade': SqliteError: FOREIGN KEY constraint failed`
    // 并把它整条当成 toast 文案。只要 handler 从这里出，invoke 就不可能再 reject。
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertTaskAccess(taskId); // P0：operator 仅可删自己的任务
    // T4 Capability 强制验证（B-4：统一守卫）
    const capErr = consumeCapabilityOrErr(capabilityToken, 'task:deleteWithCascade', { targetType: 'analysis_task', targetId: taskId });
    if (capErr) return capErr;
    const result = taskRepository.deleteTaskWithCascade(taskId);
    if (!result.success) return ipcErr(IPC_ERROR_CODES.NOT_FOUND, result.error || '任务不存在');
    return ipcOk({ deleted: true });
  }, '删除任务失败'));

  ipcMain.handle('task:getDetail', async (_event, taskId: number, mode?: unknown) => {
    if (mode !== undefined && mode !== 'report-zh' && mode !== 'report-en') throw new Error('REPORT_MODE_INVALID');
    const actor = ctx.currentUser();
    ctx.assertTaskAccess(taskId); // P0：operator 仅可读自己的任务详情
    // yieldEventLoop：让出事件循环一轮，确保已排队的 IPC 响应先处理，
    // 再执行多张子表的同步 SQLite 查询，减少主进程事件循环独占时间。
    await new Promise(resolve => setImmediate(resolve));
    if (mode) {
      if (actor !== ctx.currentUser()) throw new Error('REPORT_SESSION_CHANGED');
      ctx.assertEntityAccess('task', taskId, 'read');
      const locale = mode === 'report-en' ? 'en' : 'zh';
      return getDatabase().transaction(() => {
        const closed = readClosedReport(taskId, locale);
        if (closed) {
          // K 匿名性 / 证据附录分别沿用原 execute / export 权限，绝不由详情权限代替。
          ctx.assertEntityAccess('task', taskId, 'execute');
          ctx.assertEntityAccess('task', taskId, 'export');
          return { task: { id:taskId, task_status:'archived', task_code:closed.task_code, task_name:closed.task_name },
            closed_report: { html:closed.html, marker:closed.marker } };
        }
        const digest = reportEvidenceService.buildTaskAppendix(taskId, locale).evidence_sha256;
        return { ...processRepository.getTaskDetail(taskId), report_evidence_sha256:digest };
      })();
    }
    if (actor !== ctx.currentUser()) throw new Error('TASK_SESSION_CHANGED');
    ctx.assertTaskAccess(taskId);
    const detail = processRepository.getTaskDetail(taskId);
    const { readBackgroundSummary } = require('../../services/background-evidence/presentation') as typeof import('../../services/background-evidence/presentation');
    const background = readBackgroundSummary(taskId, detail?.task.process_code);
    return { ...detail, ...(background.length ? {background_summary:background} : {}), binding_corrections: taskBindingCorrections(getDatabase(), taskId), file_conflicts: taskFileConflictSummary(getDatabase(), taskId) };
  });

  ipcMain.handle('task:reanalyseBindingCorrection', (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(z.object({ correction_id: z.number().int().positive() }).strict(), raw);
    if (!parsed.ok) return parsed.result;
    try {
      const current = ctx.currentUser();
      capabilityManager.verify(capabilityToken || '', 'historian.import', { reusable: true });
      const db = getDatabase();
      const correction = db.prepare(`SELECT c.task_id,p.process_code FROM task_binding_corrections c JOIN historian_rebind_jobs j ON j.job_id=c.job_id
        JOIN source_profiles p ON p.profile_id=j.profile_id AND p.version=j.profile_version WHERE c.id=?`).get(parsed.data.correction_id) as { task_id: number; process_code: string } | undefined;
      if (!correction) throw new Error('更正记录不存在');
      ctx.assertEntityAccess('task', correction.task_id, 'read');
      productionBatchAccessService.assertProcessScope(current, correction.process_code);
      return ipcOk(reanalyseBindingCorrection(db, parsed.data.correction_id, { user_id: current.id, name: current.display_name || current.username }));
    } catch (error) { return ipcErr('BINDING_REANALYSIS_FAILED', (error as Error).message); }
  });

  // 接受 jsonTexts 数组（每个元素对应一个模型的返回文件），合并后一次性写库并推进状态
  // B1-4：抽离同源核心函数供 task:receiveOfflineResult 与 task:autoRouteCdpr 原地确认入账共用，严守单一验签与事务路径。
  const runReceiveOfflineResult = async (taskId: number, jsonTexts: string | string[], _operatorName: string): Promise<Record<string, unknown>> => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertTaskAccess(taskId); // P0：operator 仅可向自己的任务导入离线结果
    const operatorName = opName(_operatorName); // P0：服务端权威操作者
    const importSession = getSessionEndSignal();
    const importUser = ctx.currentUser();
    const decisionBinding = new DecisionResultBinding(taskId);
    const rejectEvidence = (errorCode: string, errorMsg: string, reasonCodes: string[], detail?: Record<string, unknown>) => {
      const evidence = {
        state: 'offline_unverified', source_mode: 'offline_import', decision_allowed: false,
        reason_codes: reasonCodes, ...(detail || {}),
      };
      try {
        auditRepository.writeAuditLog({
          action_code: 'OFFLINE_IMPORT_REJECTED', action_target_type: 'analysis_task',
          action_target_id: taskId, operator_name: operatorName, detail_json: JSON.stringify(evidence),
        });
      } catch { /* 拒绝本身不能因审计不可用而变成放行。 */ }
      return { ok: false, errorCode, errorMsg, evidence };
    };
    try {
      // 状态前置校验：仅允许处于 awaiting_offline_result 的任务导入离线结果。
      // 旧逻辑「先存建议、后流转、且不看流转返回值」会导致：对非离线态任务导入时
      // 建议仍落库（产生孤儿建议）、状态机流转被拒（返回 false）却照样回 {ok:true}，
      // UI 误报「导入成功」而任务卡死。这里前置拦截，避免脏写。
      const _task = taskRepository.getTaskById(taskId);
      if (!_task) {
        return { ok: false, errorCode: 'TASK_NOT_FOUND', error: '任务不存在' };
      }
      if (_task.task_status !== 'awaiting_offline_result') {
        return { ok: false, errorCode: 'INVALID_STATE',
          error: `任务当前状态（${_task.task_status}）不允许导入离线结果，需先处于「等待离线结果」阶段` };
      }
      // 向后兼容：旧版单字符串也能处理
      const texts = Array.isArray(jsonTexts) ? jsonTexts : [jsonTexts];
      if (texts.length === 0 || texts.length > 16 || texts.some(text => typeof text !== 'string' || text.length === 0 || text.length > 5 * 1024 * 1024)) {
        return rejectEvidence('SCHEMA_VALIDATION_FAILED', '离线结果文件数量或大小不合法', ['OFFLINE_FILE_SIZE_INVALID']);
      }
      let allRecs: Parameters<typeof recommendationRepository.saveRecommendations>[1] = [];
      const sourceFiles: Array<Record<string, unknown>> = [];
      let hasTruncatedCompletion = false;
      const decisionEvidenceSnapshots: Array<{ ml_status: 'passed' | 'not_used'; first_rule_status: 'passed' | 'violated' | 'not_applicable'; reason_codes: string[] }> = [];
      let globalIdx = 0;
      const exportHashes = new Set(taskRepository.listExportLogs(taskId)
        .map(row => String(row.export_hash || '').toLowerCase()).filter(hash => hash.length >= 16));

      const findNonFinite = (value: unknown, path = '$'): string | null => {
        if (typeof value === 'number') return Number.isFinite(value) ? null : path;
        if (Array.isArray(value)) {
          for (let i = 0; i < value.length; i++) { const bad = findNonFinite(value[i], `${path}[${i}]`); if (bad) return bad; }
        } else if (value && typeof value === 'object') {
          for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
            const bad = findNonFinite(child, `${path}.${key}`); if (bad) return bad;
          }
        }
        return null;
      };

      for (const jsonText of texts) {
        const fileStart = allRecs.length;
        // T2：离线结果 Schema 基础校验 — 确保是有效 JSON 对象，且 recommendations 字段（若存在）为数组
        let parsed: Record<string, unknown>;
        try { parsed = JSON.parse(jsonText) as Record<string, unknown>; }
        catch { return rejectEvidence('SCHEMA_VALIDATION_FAILED', '离线结果不是合法 JSON（NaN/Infinity 文字值同样禁止）', ['OFFLINE_JSON_INVALID']); }
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          return rejectEvidence('SCHEMA_VALIDATION_FAILED', '离线结果文件根节点必须为 JSON 对象', ['OFFLINE_ROOT_INVALID']);
        }
        const nonFinitePath = findNonFinite(parsed);
        if (nonFinitePath) return rejectEvidence('NON_FINITE_NUMBER', `离线结果包含 NaN/Infinity：${nonFinitePath}`, ['OFFLINE_NON_FINITE_NUMBER'], { field_path: nonFinitePath });
        if ('recommendations' in parsed && !Array.isArray(parsed.recommendations)) {
          return rejectEvidence('SCHEMA_VALIDATION_FAILED', 'recommendations 字段必须为数组', ['OFFLINE_RECOMMENDATIONS_INVALID']);
        }
        const schemaVersion = parseInt(String(parsed.schema_version), 10);
        const modelName = typeof parsed.model_name === 'string' ? parsed.model_name.trim() : '';
        const modelVersion = typeof parsed.model_version === 'string' ? parsed.model_version.trim() : '';
        const processCode = typeof parsed.process_code === 'string' ? parsed.process_code.trim() : '';
        const source = typeof parsed.source === 'string' ? parsed.source.trim() : '';
        const generatedAt = typeof parsed.generated_at === 'string' ? parsed.generated_at.trim() : '';
        const inputHash = typeof parsed.input_manifest_sha256 === 'string'
          ? parsed.input_manifest_sha256.toLowerCase().replace(/^sha256:/, '').trim() : '';
        if (schemaVersion !== 2 || source !== 'offline_gateway' || !modelName || !modelVersion || !processCode || inputHash.length < 16 || !generatedAt || !Number.isFinite(Date.parse(generatedAt))) {
          return rejectEvidence('SCHEMA_VALIDATION_FAILED', '离线结果缺少 schema_version=2、source、模型标识、process_code 或输入 Manifest Hash', ['OFFLINE_ENVELOPE_INCOMPLETE']);
        }
        const hashMatched = [...exportHashes].some(stored => inputHash === stored || inputHash.startsWith(stored) || stored.startsWith(inputHash));
        if (!hashMatched) {
          return rejectEvidence('SOURCE_HASH_MISMATCH', '输入 Manifest Hash 与本任务已导出的 CDP 记录不匹配', ['OFFLINE_SOURCE_HASH_MISMATCH'], { input_manifest_sha256: inputHash });
        }
        const payloadSha256 = crypto.createHash('sha256').update(jsonText, 'utf8').digest('hex');
        const sourceFile = { payload_sha256: payloadSha256, input_manifest_sha256: inputHash, model_name: modelName,
          model_version: modelVersion, generated_at: parsed.generated_at ?? null, finish_reason: parsed.finish_reason ?? null };
        sourceFiles.push(sourceFile);
        const reportedTruncation = parsed.finish_reason === 'length';
        // ── 回包解析：走主程序自己那套，与直连同一实现 ──────────────────────────
        //
        // 2026-09-18 之前，网关**自己**解析模型响应（找 JSON、校验 recommendations
        // 数组、比对字段码），再把解析结果塞进回包。于是同一份响应在两条路上走两套
        // 契约，"网关的结果与直连一致"根本无从谈起。现在网关只带回原始正文，
        // 解析在这里进行——C5 响应证据门、脱敏还原、第二道规则一个不少。
        //
        // 旧格式回包（直接给 recommendations、不给 raw_completion）一律拒收：
        // 它是在旧网关里解析的，没过上面这几道门，放进来等于给它们开个后门。
        const rawCompletion = typeof parsed.raw_completion === 'string' ? parsed.raw_completion : null;
        if (rawCompletion === null) {
          return rejectEvidence('OFFLINE_ENVELOPE_LEGACY',
            '这是旧版网关产出的回包（自带解析结果、不带模型原文），已不再受理。请用新版网关重新处理该 .cdp。',
            ['OFFLINE_ENVELOPE_LEGACY']);
        }

        // 取导出时留在本机的那份上下文：C5 证据白名单 + 图谱别名钥匙。
        // 认领靠 input_manifest_sha256——回包带回来的指纹，不靠时间顺序猜。
        const exportCtxRow = getDatabase().prepare(
          `SELECT graph_mode, alias_map_json, c5_context_json FROM cdp_export_contexts
           WHERE task_id = ? AND input_manifest_sha256 = ?`
        ).get(taskId, inputHash) as { graph_mode: number; alias_map_json: string | null; c5_context_json: string | null } | undefined;
        if (!exportCtxRow) {
          return rejectEvidence('OFFLINE_EXPORT_CONTEXT_MISSING',
            '找不到这份导出包在本机留下的上下文（证据白名单与别名映射）。可能是导出后清理过数据，或这份回包并非本机导出的包所产生。',
            ['OFFLINE_EXPORT_CONTEXT_MISSING'], { input_manifest_sha256: inputHash });
        }
        let c5Saved: {
          allowed_evidence_field_codes?: string[];
          evidence_refs?: unknown[];
          canonical_hash?: string | null;
          decision_evidence?: Record<string, unknown>;
          process_binding?: { local_process_code: string; exported_process_code: string };
          restoration_version?: number;
          restoration_snapshot?: unknown;
        } = {};
        let restorationSnapshot: OfflineRestorationSnapshot | undefined;
        try {
          c5Saved = exportCtxRow.c5_context_json ? JSON.parse(exportCtxRow.c5_context_json) : {};
          if (c5Saved.restoration_version !== undefined) {
            if (c5Saved.restoration_version !== 1) throw new Error('离线导出还原快照版本不受支持');
            restorationSnapshot = readOfflineRestorationSnapshot(c5Saved.restoration_snapshot, taskId);
          }
        } catch (snapshotError) {
          return rejectEvidence('OFFLINE_EXPORT_CONTEXT_INVALID', (snapshotError as Error).message,
            ['OFFLINE_EXPORT_CONTEXT_INVALID'], { input_manifest_sha256: inputHash });
        }
        // DEF-4：工艺归属取本机按任务 + 完整导出指纹认领的冻结绑定。
        // 网关只搬运出境别名，不能让网关获知真实工艺编码，也不能任意接受 PROC_ 前缀。
        const processBinding = c5Saved.process_binding;
        const expectedProcessCode = processBinding?.exported_process_code ?? _task.process_code;
        if ((processBinding && processBinding.local_process_code !== _task.process_code)
          || processCode !== expectedProcessCode) {
          return rejectEvidence('PROCESS_MISMATCH', '离线结果 process_code 与任务不一致', ['OFFLINE_PROCESS_MISMATCH'], { expected: expectedProcessCode, actual: processCode });
        }
        const savedDecisionEvidence = c5Saved.decision_evidence ?? {};
        decisionEvidenceSnapshots.push({
          ml_status: savedDecisionEvidence.ml_status === 'passed' ? 'passed' : 'not_used',
          first_rule_status: savedDecisionEvidence.first_rule_status === 'passed' || savedDecisionEvidence.first_rule_status === 'violated'
            ? savedDecisionEvidence.first_rule_status : 'not_applicable',
          reason_codes: Array.isArray(savedDecisionEvidence.reason_codes)
            ? [...new Set(savedDecisionEvidence.reason_codes.filter((code): code is string => typeof code === 'string'))]
            : ['ML_EVIDENCE_NOT_CAPTURED'],
        });

        let rawRecs: Record<string, unknown>[] = [];
        let strictGraphHandled = false;
        if (exportCtxRow.graph_mode === 1) {
          // ── 图拓扑感知脱敏（YAML 契约）的离线还原 ──────────────────────────
          // 出境的是 Node_XXXXXXXX / Fluid_XXXX 这类别名，钥匙（反查表）留在本机的
          // cdp_export_contexts 里。这里把它装回一个 ObfuscationContext 再还原。
          //
          // ⚠ 与直连的**唯一**差异：直连在 Zod 解析失败时会再追问模型两次，
          //   离线没有模型可问，只能一次定胜负。解析不出就如实拒绝，并说清这个差异，
          //   绝不悄悄降级成另一套解析，也不把宽松解析的结果当正式建议。
          const graphTaskDetail = processRepository.getTaskDetail(taskId);
          if (!graphTaskDetail) return rejectEvidence('TASK_DETAIL_MISSING', '无法构建本地复核上下文', ['OFFLINE_TASK_CONTEXT_MISSING']);
          let decrypted: { target_node_restored: string; target_metric_restored: string; action_type: string; reasoning_chain_restored: string; is_loose_parse: boolean; raw_payload: {target_node: string} };
          try {
            const { createDecryptionEngine } = require('../../services/decryption-engine') as typeof import('../../services/decryption-engine');
            const { ObfuscationContext } = require('../../services/obfuscation-engine') as typeof import('../../services/obfuscation-engine');
            const extFieldCodes = (graphTaskDetail.process_metric_values || [])
              .filter((m: { is_external_send: boolean | number }) => m.is_external_send)
              .map((m: { field_code: string }) => m.field_code);
            const obfCtx = new ObfuscationContext(taskId);
            obfCtx.loadAliasMap(exportCtxRow.alias_map_json ? JSON.parse(exportCtxRow.alias_map_json) : {});
            decrypted = createDecryptionEngine(extFieldCodes)
              .parseAndRestoreWithRetry([rawCompletion], obfCtx, 0) as typeof decrypted;
            if (decrypted && !decrypted.is_loose_parse) {
              const nodeRestored = obfCtx.getNodeAliasEntries().some(entry => entry.alias === decrypted.raw_payload.target_node);
              // A long HMAC alias is meaningful only in the frozen inventory of this export.
              // Do not recover a missing old snapshot from the current dictionary or another task.
              const metricToken = (decrypted.raw_payload as {target_metric?:string}).target_metric?.trim() || '';
              if (/^F_[A-F0-9]{20}$/i.test(metricToken)) {
                const matches = (restorationSnapshot?.identities ?? []).filter(entry => entry.alias === metricToken);
                const canonical = new Set(matches.map(entry=>entry.canonical));
                if (canonical.size !== 1 || !matches[0]?.canonical || /^F_[A-F0-9]{20}$/i.test(matches[0].canonical)) {
                  return rejectEvidence('GRAPH_RESTORATION_FAILED','导出快照不能唯一还原图谱目标字段',['OFFLINE_GRAPH_RESTORATION_FAILED']);
                }
                decrypted.target_metric_restored = matches[0].canonical;
              }
              if (!nodeRestored || !decrypted.target_metric_restored?.trim()) {
                return rejectEvidence('GRAPH_RESTORATION_FAILED', '图谱建议的节点或目标字段未能从导出快照精确还原', ['OFFLINE_GRAPH_RESTORATION_FAILED']);
              }
              strictGraphHandled = true;
            }
          } catch (graphErr) {
            // ⚠ 图谱那一路在直连里是**覆盖层，不替换现有路径**
            //   （external-model-call-service 的原话）。所以这里解析不出来不是失败，
            //   只是这次没有图谱建议——记一笔审计，继续走标准 V2 链。
            //   第一版写成了二选一，实测模型按 v2 契约作答时会整包被拒。
            try {
              auditRepository.writeAuditLog({
                action_code: 'OFFLINE_GRAPH_PARSE_SKIPPED',
                action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName,
                detail_json: JSON.stringify({ input_manifest_sha256: inputHash, reason: (graphErr as Error).message }),
              });
            } catch { /* 审计失败不得掩盖这次跳过 */ }
            decrypted = null as never;
          }
          if (decrypted && decrypted.is_loose_parse) {
            // 与直连同一裁定：宽松解析的产物质量不足，不落推荐库（直连写的是
            // GRAPH_MODE_LOOSE_PARSE_SKIP 审计后跳过，这里同样跳过而不是整包拒收）。
            try {
              auditRepository.writeAuditLog({
                action_code: 'OFFLINE_GRAPH_LOOSE_PARSE_SKIP',
                action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName,
                detail_json: JSON.stringify({ input_manifest_sha256: inputHash }),
              });
            } catch { /* 同上 */ }
            decrypted = null as never;
          }
          if (decrypted) {
          const dirMap: Record<string, string> = { INCREASE: 'increase', DECREASE: 'decrease', HOLD: 'hold' };
          const scopedGraph = contextRetrievalService.retrieve({ processCode: _task.process_code!, budget: { max_nodes: 5000, max_edges: 10000 } });
          const physics = graphRecommendationPhysics(decrypted.target_node_restored,
            graphRagService.validateMassBalance(scopedGraph.nodes, scopedGraph.edges),
            graphRagService.validateHydraulicHead(scopedGraph.nodes, scopedGraph.edges));
          allRecs.push({
            ...physics,
            task_id: taskId,
            recommendation_code: `OFFLINE_GR_${taskId}_${globalIdx + 1}_${Date.now()}`,
            recommendation_type: 'process_adjustment' as never,
            goal_type: 'stability_target' as never,
            goal_text: _task.target_summary ?? '图谱逆向溯因分析',
            action_target_type: 'metric' as never,
            action_target_code: decrypted.target_metric_restored,
            action_target_name: decrypted.target_node_restored,
            action_direction: (dirMap[decrypted.action_type] ?? 'hold') as never,
            suggested_range_min: null,
            suggested_range_max: null,
            unit: null,
            priority_level: 'high' as never,
            completion_truncated: reportedTruncation ? 1 : 0,
            risk_level: 'medium' as never,
            constraint_notes: '来源：图拓扑感知脱敏网关（经外发网关离线搬运）',
            risk_notes: null,
            evidence_rules_json: null as unknown as string,
            evidence_experiences_json: null as unknown as string,
            evidence_cases_json: null as unknown as string,
            model_reasoning_summary: `[${modelName}] ${restoreOutboundIdentityPayload(taskId, decrypted.reasoning_chain_restored, restorationSnapshot?.identities)}`,
            confidence_level: 'medium' as never,
            expert_decision_status: 'pending' as never,
            final_execution_value: null as never,
            expert_feedback_note: null as never,
          });
            hasTruncatedCompletion ||= reportedTruncation;
            globalIdx += 1;
          }
        }
        if (!strictGraphHandled) {
        const processed = processOutboundCompletion({
          taskId,
          contentToParse: rawCompletion,
          contextPackage: taskContextBuilder.build(processRepository.getTaskDetail(taskId)!) as unknown as Record<string, unknown>,
          c5AllowedEvidenceFieldCodes: c5Saved.allowed_evidence_field_codes ?? [],
          c5EvidenceRefs: (c5Saved.evidence_refs ?? []) as never,
          c5ContextHash: c5Saved.canonical_hash ?? null,
          restorationSnapshot,
          requestId: `offline-import-${inputHash.slice(0, 16)}`,
          operatorName,
        });
        if (!processed.ok) {
          return rejectEvidence(processed.reasonCode, processed.message, ['OFFLINE_' + processed.reasonCode]);
        }
        // 图谱覆盖层已经落了建议时，V2 链为空不算失败（直连同理：两条是叠加关系）。
        if (processed.empty && allRecs.length === fileStart) {
          return rejectEvidence('OFFLINE_COMPLETION_UNPARSEABLE',
            `模型回包解析不出结构化结果（finish_reason=${parsed.finish_reason ?? '未知'}）。若它是 length，说明输出预算被思维链吃光了，不是格式问题。`,
            ['OFFLINE_COMPLETION_UNPARSEABLE'],
            { finish_reason: parsed.finish_reason ?? null, usage: parsed.usage ?? null });
        }
          rawRecs = processed.recommendations as unknown as Record<string, unknown>[];
          const truncated = reportedTruncation || processed.responsePayload?.truncated === true;
          hasTruncatedCompletion ||= truncated;
          if (truncated && allRecs.length > fileStart) allRecs[fileStart].completion_truncated = 1;
          for (const rec of rawRecs) rec.completion_truncated = truncated ? 1 : 0;
        }
        // 图谱分支已直接把还原后的建议塞进 allRecs，rawRecs 留空；
        // 标准 V2 分支则在这里逐条过"离线额外三件事"。
        for (const r of rawRecs) {
          globalIdx++;
          // 建议已由主程序自己的链条解析、还原、过完第二道规则，形状就是仓储层的形状。
          // 这里只做离线路径**额外**要做的三件事：
          //   ① 字段码仍要落在本机字典或本任务数据里（回包是从外面拿回来的，不能免检）；
          //   ② 建议码换成 OFFLINE_ 前缀，和直连产出的分得开；
          //   ③ 推理摘要前缀标出模型名，专家决策中心据此看得出来源。
          const fieldCode = typeof r.action_target_code === 'string' ? r.action_target_code.trim() : '';
          if (!fieldCode || !/^[A-Za-z0-9_.:-]+$/.test(fieldCode)) {
            return rejectEvidence('FIELD_CODE_INVALID', `第 ${globalIdx} 条建议缺少合法 action_target_code`, ['OFFLINE_FIELD_CODE_INVALID']);
          }
          const knownField = getDatabase().prepare('SELECT 1 FROM field_dictionary WHERE field_code=?').get(fieldCode)
            || getDatabase().prepare(`SELECT 1 FROM (
              SELECT field_code FROM task_process_metric_values WHERE task_id=?
              UNION ALL SELECT field_code FROM task_raw_material_metric_values WHERE task_id=?
              UNION ALL SELECT field_code FROM task_product_result_values WHERE task_id=?
            ) WHERE field_code=? LIMIT 1`).get(taskId, taskId, taskId, fieldCode);
          if (!knownField) {
            return rejectEvidence('FIELD_CODE_UNKNOWN', `第 ${globalIdx} 条建议字段 ${fieldCode} 未在字段字典或任务数据中登记`, ['OFFLINE_FIELD_CODE_UNKNOWN'], { field_code: fieldCode });
          }
          const reasoningRaw = typeof r.model_reasoning_summary === 'string' ? r.model_reasoning_summary : '';
          allRecs.push({
            ...(r as unknown as (typeof allRecs)[number]),
            task_id: taskId,
            recommendation_code: `OFFLINE_${taskId}_${globalIdx}_${Date.now()}`,
            model_reasoning_summary: `[${modelName}]${reasoningRaw ? ' ' + reasoningRaw : ''}`,
            expert_decision_status: 'pending' as never,
          });
        }
      }
      if (allRecs.length === 0) return rejectEvidence('NO_RECOMMENDATIONS', '离线结果没有可导入的建议', ['OFFLINE_NO_RECOMMENDATIONS']);

      // Both transports admit the actual survivors, not the fact that some rows were filtered.
      // A cross-field/global hard failure can persist after dropping a named field.
      const check = (items: typeof allRecs): SecondRuleDecision => {
        const local = ruleEngineService.checkRestoredRecommendations(taskId, { recommendations: items });
        const global = ruleEngineService.evaluateGlobalConstraints(taskId);
        return { passed: local.passed === true && global.passed === true,
          determinate: local.determinate === true && global.determinate === true,
          violations: [...local.violations, ...global.violations], summary: [local.summary, global.summary].filter(Boolean).join('；') };
      };
      const admitted = admitRestoredCandidates(taskId, allRecs, check);
      if (!admitted.ok) {
        const code = admitted.reason === 'SECOND_RULE_EXECUTION_FAILED' ? 'RULE_EXECUTION_FAILED'
          : admitted.reason === 'SECOND_RULE_INDETERMINATE' ? 'RULE_INDETERMINATE' : 'RULE_VIOLATION';
        return rejectEvidence(code, '离线建议未通过本地第二道规则，未写入建议库', ['OFFLINE_' + code]);
      }
      const dropped = allRecs.filter(item => !admitted.candidates.includes(item));
      const ruleResult = admitted.decision;
      allRecs = admitted.candidates;
      if (dropped.length) {
        auditRepository.writeAuditLog({ action_code: 'OFFLINE_IMPORT_HARD_VIOLATION_DROPPED',
          action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName,
          detail_json: JSON.stringify({ dropped_codes: dropped.map(r => r.action_target_code) }) });
      }
      if (ruleResult.violations.length > 0) {
        // 软警告不拦，但必须留痕——否则"放行了什么"就查不到了。
        try {
          auditRepository.writeAuditLog({
            action_code: 'OFFLINE_IMPORT_SOFT_WARNING_PASSED',
            action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName,
            detail_json: JSON.stringify({ violations: ruleResult.violations }),
          });
        } catch { /* 审计失败不得改变放行结论 */ }
      }

      // 决策证据只从本机导出上下文取值，绝不采纳离线网关回包里的自报状态。
      // 旧版上下文没有 ML 资格快照时明确记为未采集；Hash/规则原因留在外层运输证据。
      const decisionEvidence = {
        state: 'complete', source_mode: 'offline_import',
        ml_status: decisionEvidenceSnapshots.some(snapshot => snapshot.ml_status === 'passed') ? 'passed' : 'not_used',
        first_rule_status: decisionEvidenceSnapshots.some(snapshot => snapshot.first_rule_status === 'violated')
          ? 'violated'
          : decisionEvidenceSnapshots.length && decisionEvidenceSnapshots.every(snapshot => snapshot.first_rule_status === 'passed')
            ? 'passed' : 'not_applicable',
        rule_status: 'passed', missing_evidence: [], decision_allowed: true,
        reason_codes: [...new Set(decisionEvidenceSnapshots.flatMap(snapshot => snapshot.reason_codes))],
      };
      const evidence = {
        state: 'offline_verified', source_mode: 'offline_import', decision_allowed: true,
        reason_codes: ['OFFLINE_HASH_VERIFIED', 'OFFLINE_RULES_PASSED'],
        decision_evidence: decisionEvidence,
        payload_sha256: sourceFiles.map(file => file.payload_sha256),
      };
      const db = getDatabase();
      await decisionBinding.prepare(allRecs);
      const commit = db.transaction(() => {
        if (importSession.aborted || ctx.currentUser().id !== importUser.id || getDatabase() !== db) throw new Error('STATE_CONFLICT');
        ctx.assertTaskAccess(taskId);
        const current = taskRepository.getTaskById(taskId);
        if (!current || current.task_status !== 'awaiting_offline_result') throw new Error('STATE_CONFLICT');
        assertWritableNow(taskId, allRecs, check);
        recommendationRepository.saveRecommendations(taskId, allRecs, decisionBinding.collect);
        const snapshotId = crypto.randomUUID();
        auditRepository.createDecisionSnapshot({
          snapshot_id: snapshotId, task_id: taskId,
          completion_json: decisionBinding.seal(snapshotId, {
            completion_state: hasTruncatedCompletion ? 'partial_success' : 'success',
            truncated: hasTruncatedCompletion,
            salvaged_count: allRecs.filter(rec => rec.completion_truncated === 1).length, files: sourceFiles,
          }, 'offline_import', 'offline', decisionEvidence.first_rule_status),
        });
        const manifestId = runManifestService.createOn(db, {
          entityType: 'offline_import', entityId: taskId, taskId,
          // 快照只保存来源摘要与建议内容 Hash；建议真实数值已落业务表，不在 Manifest 冗余明文。
          inputSnapshot: {
            files: sourceFiles,
            recommendation_count: allRecs.length,
            recommendation_fields: [...new Set(allRecs.map(rec => rec.action_target_code))].sort(),
            recommendations_sha256: semanticHashRef('task.offline-import-recommendations', allRecs),
          },
          modelVersion: sourceFiles.map(file => String(file.model_version)).join(','),
          modelPool: sourceFiles.map(file => ({ name: file.model_name, version: file.model_version })),
          ruleSet: { summary: ruleResult.summary, violations: ruleResult.violations },
          settings: {
            evidence_state: 'offline_verified', source_mode: 'offline_import', decision_allowed: true,
            decision_evidence: decisionEvidence,
          },
          algorithmVersion: 'offline-gateway-v2',
        });
        const moved = taskStateMachine.transition(taskId, 'awaiting_expert_decision' as any, operatorName);
        if (!moved) throw new Error('STATE_CONFLICT');
        // V6.7 J62：把这次回包对应的**那一行导出记录**标成已导入。
        // 在这里、在同一个事务里：导入成功与台账更新必须同生共死，
        // 否则会出现"建议已入库、台账还写着 pending"的自相矛盾状态。
        // 认领靠回包自带的 input_manifest_sha256（= 导出时记下的 export_hash）。
        for (const hash of new Set(sourceFiles.map(file => String(file.input_manifest_sha256 || '')))) {
          if (hash.length >= 16) taskRepository.markExportLogImported(taskId, hash);
        }
        auditRepository.writeAuditLog({
          action_code: 'OFFLINE_IMPORT_VERIFIED', action_target_type: 'analysis_task', action_target_id: taskId,
          operator_name: operatorName, detail_json: JSON.stringify({ ...evidence, manifest_id: manifestId, rec_count: allRecs.length }),
        });
        return manifestId;
      });
      let manifestId: number;
      try { manifestId = commit(); }
      catch (commitErr) {
        if ((commitErr as Error).message.startsWith('SECOND_RULE_')) return rejectEvidence('RULE_CHANGED_BEFORE_COMMIT', '规则证据在写入前不再完整，本次导入已回滚', ['OFFLINE_RULE_CHANGED_BEFORE_COMMIT']);
        if ((commitErr as Error).message === 'STATE_CONFLICT') return rejectEvidence('STATE_CONFLICT', '任务状态已变化，离线导入已完整回滚', ['OFFLINE_STATE_CONFLICT']);
        return rejectEvidence('ATOMIC_COMMIT_FAILED', `离线导入事务失败，已完整回滚：${(commitErr as Error).message}`, ['OFFLINE_ATOMIC_COMMIT_FAILED']);
      }
      return { ok: true, rec_count: allRecs.length, file_count: texts.length, manifest_id: manifestId, evidence };
    } catch (e: any) {
      log.error(`[task:importOfflineResult] 导入失败: ${e}`);
      return { ok: false, error: '离线结果导入失败，请确认文件格式符合 CDPR1 规范' };
    }
  };

  ipcMain.handle('task:receiveOfflineResult', async (_event, taskId: number, jsonTexts: string | string[], _operatorName: string) =>
    runReceiveOfflineResult(taskId, jsonTexts, _operatorName));

  // Q184-A / Q164：默认只保存审计。第四参只对本次新笔记生效，不复用历史正文。
  ipcMain.handle('task:saveLocalNotes', (_event, taskId: unknown, notes: unknown, noteType?: unknown, allowTaskModel?: unknown) => {
    const input = parseIpcInput(z.object({
      taskId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      notes: z.string().max(20000).trim().min(1),
      noteType: z.enum(['sop', 'incident_review', 'maintenance_log', 'other']).optional(),
      allowTaskModel: z.boolean().optional(),
    }).strict(), { taskId, notes, noteType, allowTaskModel });
    if (!input.ok) return input.result;
    const db = getDatabase();
    const data = input.data;
    try {
      return db.transaction(() => {
        const actor = ctx.currentUser();
        const active = db.prepare('SELECT 1 FROM users WHERE id=? AND username=? AND role=? AND is_active=1')
          .get(actor.id, actor.username, actor.role);
        if (!active) return ipcErr('ENTITY_ACCESS_DENIED', '当前用户不可写入任务笔记');
        // 拒绝事件也属于审计事实；以拒绝回执结束事务，不能把鉴权守卫的审计一起回滚。
        try {
          ctx.assertEntityAccess('task', data.taskId, 'write');
          assertTaskInputsWritable(db, data.taskId);
        } catch (error) {
          if (error instanceof TaskInputsFrozenError) return ipcErr(error.errorCode, error.message);
          if ((error as { errorCode?: string })?.errorCode?.startsWith('ENTITY_')) {
            return ipcErr('ENTITY_ACCESS_DENIED', '当前用户不可写入任务笔记');
          }
          throw error;
        }
        const { auditId, taskModelAllowed } = saveTaskNoteReceipt(db, actor, data);
        const saved = ipcOk(true, auditId);
        return data.allowTaskModel === true ? { ...saved, taskModelAllowed } : saved;
      }).immediate();
    } catch {
      return ipcErr('AUDIT_UNAVAILABLE', '任务笔记未能保存，请稍后重试');
    }
  });

  // Batch 1（P0）：无大模型本地确定性 6 章报告
  const LocalEngineReportInput = z.object({
    taskId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    language: z.enum(['zh', 'en']).optional(),
  }).strict();
  ipcMain.handle('task:generateLocalEngineReport', (_event, input: unknown) => {
    const parsed = parseIpcInput(LocalEngineReportInput, input);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      ctx.assertEntityAccess('task', parsed.data.taskId, 'read');
      return ipcOk(generateLocalEngineReport(parsed.data.taskId, { language: parsed.data.language }));
    } catch (e) {
      const code = (e as { errorCode?: string })?.errorCode || 'LOCAL_REPORT_FAILED';
      return ipcErr(code, (e as Error).message);
    }
  });

  // B1-4（OPT-02）：.cdpr 离线结果文件预检 + 原地同源事务确认入账
  // 预检（confirm=false）仅返回验签摘要、匹配任务与建议条数，绝不写库；
  // 确认入账（confirm=true）直接调用 task.ts 同源 runReceiveOfflineResult 事务（suggestions + export_logs + task_status 原子更新），
  // 篡改、未签名、旧格式无 raw_completion 或指纹不匹配包严格拒收且绝不登记“已入账”回执。
  const AutoRouteCdprInput = z.object({
    filePath: z.string().trim().min(1).max(1024),
    taskId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    confirm: z.boolean().optional(),
  }).strict();
  ipcMain.handle('task:autoRouteCdpr', async (_event, input: unknown) => {
    const parsed = parseIpcInput(AutoRouteCdprInput, input);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      const actor = ctx.currentUser();
      const actorInfo = { id: actor.id, username: actor.display_name || actor.username };
      if (parsed.data.taskId) {
        ctx.assertEntityAccess('task', parsed.data.taskId, parsed.data.confirm ? 'write' : 'read');
      }
      const inspected = inspectCdprForInPlaceCommit({
        filePath: parsed.data.filePath,
        taskId: parsed.data.taskId,
      });
      const { rawText, ...preview } = inspected;
      if (!parsed.data.taskId && preview.matchedTaskId) {
        ctx.assertEntityAccess('task', preview.matchedTaskId, parsed.data.confirm ? 'write' : 'read');
      }
      if (!parsed.data.confirm) {
        return ipcOk(preview);
      }
      if (!preview.matchedTaskId) {
        const { errorCode, messageCode, errorMsg } = ipcErr('TASK_NOT_FOUND', '缺少目标任务 ID，无法完成入账');
        return ipcOk({
          ...preview,
          committed: false,
          committedToTask: false,
          mode: 'rejected',
          errorCode,
          messageCode,
          message: errorMsg,
        });
      }
      const targetTaskId = preview.matchedTaskId;
      ctx.assertEntityAccess('task', targetTaskId, 'write');
      const commitRes = await runReceiveOfflineResult(targetTaskId, [rawText], actorInfo.username);
      if (commitRes.ok !== true) {
        const errCode = typeof commitRes.errorCode === 'string' ? commitRes.errorCode : 'OFFLINE_IMPORT_REJECTED';
        const errMsg = typeof commitRes.errorMsg === 'string'
          ? commitRes.errorMsg
          : (typeof commitRes.error === 'string' ? commitRes.error : '离线结果验签或规则校验未通过，已拒收');
        const { errorCode, messageCode, errorMsg } = ipcErr(errCode, errMsg);
        return ipcOk({
          ...preview,
          matchedTaskId: targetTaskId,
          committed: false,
          committedToTask: false,
          mode: 'rejected',
          errorCode,
          messageCode,
          message: errorMsg,
        });
      }
      const recCount = typeof commitRes.rec_count === 'number' ? commitRes.rec_count : preview.recommendationCount;
      const manifestId = typeof commitRes.manifest_id === 'number' ? commitRes.manifest_id : undefined;
      try {
        recordCdprRouteReceipt({
          fileName: preview.fileName,
          taskId: targetTaskId,
          taskCode: preview.matchedTaskCode,
          matchedBy: preview.matchedBy,
          recommendationCount: recCount,
          isCdpr1: true,
        }, actorInfo);
      } catch (receiptErr) {
        log.warn(`[task:autoRouteCdpr] 同源事务已提交，但补记归位回执失败: ${(receiptErr as Error).message}`);
      }
      try {
        auditRepository.writeAuditLog({
          action_code: 'CDPR_AUTO_ROUTED',
          action_target_type: 'task',
          action_target_id: targetTaskId,
          action_target_uuid: preview.matchedTaskCode ?? undefined,
          operator_name: actorInfo.username,
          detail_json: JSON.stringify({
            file_name: preview.fileName,
            matched_by: preview.matchedBy,
            recommendation_count: recCount,
            manifest_id: manifestId ?? null,
            committed_to_task: true,
          }),
        });
      } catch { /* 审计失败不得推翻已提交的同源事务 */ }
      return ipcOk({
        ...preview,
        matchedTaskId: targetTaskId,
        committed: true,
        committedToTask: true,
        mode: 'committed_offline_result',
        signatureStatus: 'verified_envelope',
        taskStatus: 'awaiting_expert_decision',
        recCount,
        manifestId,
        message: `已完成验签并原地同事务入账 ${recCount} 条建议，任务 #${targetTaskId} 已进入「待专家决策」阶段。`,
      });
    } catch (e) {
      const code = (e as { errorCode?: string })?.errorCode || 'CDPR_ROUTE_FAILED';
      return ipcErr(code, (e as Error).message);
    }
  });
}
