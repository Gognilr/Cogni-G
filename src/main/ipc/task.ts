import { makeLogger } from '../logger';
const log = makeLogger('IPC/Task');
import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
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

export function registerTaskHandlers(ctx: IpcContext): void {

  // P0 越权修复：服务端权威操作者名（绝不信任渲染进程传入的 operatorName，
  // 否则审计链 / 状态机归属可被伪造）。
  const opName = (fallback?: string): string => {
    try { return ctx.currentUser().display_name; } catch { return fallback || '系统'; }
  };

  ipcMain.handle('task:create', (_event, params) => {
    // W-33 / P0-#2：归属一律服务端权威——creator_user_id 取当前用户 id（稳定主键），
    // creator_name 取 display_name 作展示标签。绝不信任渲染进程传入的归属值。
    const cu = (() => { try { return ctx.currentUser(); } catch { return null; } })();
    if (cu && params) {
      params = { ...params, creator_user_id: cu.id, creator_name: params.creator_name || cu.display_name };
    }
    // P0-A3：cycle_id 存在性校验——不存在则降级为 null（不阻断建任务，符合降级哲学）
    if (params && params.cycle_id != null) {
      if (!cycleRepository.getCycle(params.cycle_id)) {
        params = { ...params, cycle_id: null, cycle_phase_hours: null };
      }
    }
    return taskRepository.createTask(params);
  });

  ipcMain.handle('task:list', (_event, params) => {
    // W-33 / P0-#2：operator 只能看自己创建的任务（按 creator_user_id 稳定主键）；admin 看全部
    const cu = (() => { try { return ctx.currentUser(); } catch { return null; } })();
    if (cu && cu.role === 'operator') {
      return taskRepository.listTasks({ ...(params || {}), creator_user_id: cu.id });
    }
    return taskRepository.listTasks(params);
  });

  ipcMain.handle('task:getById', (_event, taskId: number) => {
    ctx.assertTaskAccess(taskId); // P0：operator 仅可读自己的任务
    return taskRepository.getTaskById(taskId);
  });

  ipcMain.handle('task:getByCode', (_event, taskCode: string) => {
    const task = taskRepository.getTaskByCode(taskCode);
    // P0：operator 仅可读自己的任务（按 code 查到后再校验归属）
    if (task) ctx.assertTaskAccess(task.id);
    return task;
  });

  ipcMain.handle('task:update', (_event, taskId: number, updates: Record<string, unknown>) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertTaskAccess(taskId); // P0：operator 仅可改自己的任务
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) throw new Error('updates 必须是对象');
    // 状态机闸：task_status 的变更必须走 task:transition（含 canTransition 合法性校验、
    // ready_for_review 数据完整性校验、审计日志、桌面通知）。task:update 是通用属性更新通道，
    // 若放行 task_status 即可绕过整个状态机（如 draft 直接跳 archived、反向回退等）。
    // 这里剥离 task_status 并告警，使「状态机是唯一状态源」的约束在服务端成立。
    if ('task_status' in updates) {
      log.warn(`[task:update] 已忽略 task_status 字段（taskId=${taskId}）：状态变更请改用 task:transition`);
      const { task_status: _ignored, ...rest } = updates;
      updates = rest;
    }
    // P0-A3：cycle_id 存在性校验——不存在则降级为 null（不阻断更新，符合降级哲学）
    if ('cycle_id' in updates && updates.cycle_id != null) {
      if (!cycleRepository.getCycle(updates.cycle_id as number)) {
        updates = { ...updates, cycle_id: null, cycle_phase_hours: null };
      }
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

  ipcMain.handle('task:transition', (_event, taskId: number, toStatus: string, _operatorName: string) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertNonEmptyString(toStatus, 'toStatus');
    ctx.assertTaskAccess(taskId); // P0：operator 仅可流转自己的任务
    const operatorName = opName(_operatorName); // P0：服务端权威操作者，防审计伪造
    // P1：进入 archived 时，状态流转 + 归档落库须原子化——否则若 archiveTask 抛错，
    // 主表状态已是 archived 却无 analysis_tasks_archive 行（数据不一致）。
    // 用单一事务包裹两步（better-sqlite3 嵌套事务=savepoint，内层失败整体回滚）。
    if (toStatus === 'archived') {
      const db = getDatabase();
      let result: unknown;
      db.transaction(() => {
        result = taskStateMachine.transition(taskId, 'archived' as any, operatorName);
        if (result) {
          // #11：archiveTask 失败必须 throw 触发整体回滚，否则主表已置 archived
          //       却无归档行（前端仍按 result=true 报"成功"，实则未真正归档）。
          const ar = taskRepository.archiveTask(taskId, operatorName);
          if (!ar.success) throw new Error(ar.error || '归档落库失败');
        }
      })();
      return result;
    }
    return taskStateMachine.transition(taskId, toStatus as any, operatorName);
  });

  // #12/#22：清除/设置任务未读标志（前端点开决策/反馈中心的任务时清零）。
  ipcMain.handle('task:setUnread', (_event, taskId: number, unread: boolean) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertTaskAccess(taskId);
    taskRepository.setUnread(taskId, !!unread);
    return true;
  });

  ipcMain.handle('task:archive', (_event, taskId: number, _operatorName: string) => {
    ctx.assertTaskAccess(taskId); // P0：operator 仅可归档自己的任务
    return taskRepository.archiveTask(taskId, opName(_operatorName));
  });

  ipcMain.handle('task:listArchived', (_event, params: any) => {
    // P0-#2：operator 仅可见自己创建的归档任务（按 creator_user_id）
    const cu = (() => { try { return ctx.currentUser(); } catch { return null; } })();
    const p = { ...(params || {}) };
    if (cu && cu.role === 'operator') p.creator_user_id = cu.id;
    return taskRepository.listArchivedTasks(p);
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
    // P0-#2：operator 仅可见自己创建的软归档任务（按 creator_user_id）
    const cu = (() => { try { return ctx.currentUser(); } catch { return null; } })();
    const p = { ...(params || {}) };
    if (cu && cu.role === 'operator') p.creator_user_id = cu.id;
    return taskRepository.listSoftArchivedTasks(p);
  });

  ipcMain.handle('task:deleteWithCascade', (_event, taskId: number, capabilityToken?: string) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertTaskAccess(taskId); // P0：operator 仅可删自己的任务
    // T4 Capability 强制验证（B-4：统一守卫）
    const capErr = consumeCapabilityOrErr(capabilityToken, 'task:deleteWithCascade', { targetType: 'analysis_task', targetId: taskId });
    if (capErr) return capErr;
    return taskRepository.deleteTaskWithCascade(taskId);
  });

  ipcMain.handle('task:getDetail', async (_event, taskId: number) => {
    ctx.assertTaskAccess(taskId); // P0：operator 仅可读自己的任务详情
    // yieldEventLoop：让出事件循环一轮，确保已排队的 IPC 响应先处理，
    // 再执行多张子表的同步 SQLite 查询，减少主进程事件循环独占时间。
    await new Promise(resolve => setImmediate(resolve));
    return processRepository.getTaskDetail(taskId);
  });

  // 接受 jsonTexts 数组（每个元素对应一个模型的返回文件），合并后一次性写库并推进状态
  ipcMain.handle('task:receiveOfflineResult', async (_event, taskId: number, jsonTexts: string | string[], _operatorName: string) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertTaskAccess(taskId); // P0：operator 仅可向自己的任务导入离线结果
    const operatorName = opName(_operatorName); // P0：服务端权威操作者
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
      const allRecs: Parameters<typeof recommendationRepository.saveRecommendations>[1] = [];
      let globalIdx = 0;

      for (const jsonText of texts) {
        // T2：离线结果 Schema 基础校验 — 确保是有效 JSON 对象，且 recommendations 字段（若存在）为数组
        const parsed = JSON.parse(jsonText) as Record<string, unknown>;
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          return { ok: false, errorCode: 'SCHEMA_VALIDATION_FAILED', errorMsg: '离线结果文件根节点必须为 JSON 对象' };
        }
        if ('recommendations' in parsed && !Array.isArray(parsed.recommendations)) {
          return { ok: false, errorCode: 'SCHEMA_VALIDATION_FAILED', errorMsg: 'recommendations 字段必须为数组' };
        }
        // 取顶层 model_name 作为来源标签（网关程序应在返回文件顶层写入此字段）
        const modelName = (parsed.model_name as string) || '离线模型';
        const rawRecs = (Array.isArray(parsed.recommendations) ? parsed.recommendations : []) as Record<string, unknown>[];
        for (const r of rawRecs) {
          globalIdx++;
          // 将 model_name 前缀写入 model_reasoning_summary，方便专家决策中心区分来源
          const reasoningRaw = typeof r.reasoning === 'string' ? r.reasoning
            : (typeof r.model_reasoning_summary === 'string' ? r.model_reasoning_summary : '');
          allRecs.push({
            task_id: taskId,
            recommendation_code: `OFFLINE_${taskId}_${globalIdx}_${Date.now()}`,
            recommendation_type: ((r.recommendation_type as string) || 'parameter_adjustment') as any,
            goal_type: ((r.goal_type as string) || 'performance') as any,
            goal_text: (r.goal_text as string) || '',
            action_target_type: ((r.action_target_type as string) || 'process_parameter') as any,
            action_target_code: (r.action_target_code as string) || '',
            action_target_name: (r.action_target_name as string) || '',
            action_direction: ((r.action_direction as string) || 'adjust') as any,
            suggested_range_min: typeof r.suggested_range_min === 'number' ? r.suggested_range_min : null,
            suggested_range_max: typeof r.suggested_range_max === 'number' ? r.suggested_range_max : null,
            unit: typeof r.unit === 'string' ? r.unit : null,
            priority_level: (typeof r.priority_level === 'number' ? r.priority_level : 1) as any,
            risk_level: ((r.risk_level as string) || 'low') as any,
            constraint_notes: typeof r.constraint_notes === 'string' ? r.constraint_notes : null,
            risk_notes: typeof r.risk_notes === 'string' ? r.risk_notes : null,
            evidence_rules_json: null as unknown as string,
            evidence_experiences_json: null as unknown as string,
            evidence_cases_json: null as unknown as string,
            model_reasoning_summary: `[${modelName}]${reasoningRaw ? ' ' + reasoningRaw : ''}`,
            confidence_level: ((r.confidence_level as string) || 'medium') as any,
            expert_decision_status: 'pending' as any,
            final_execution_value: null as any,
            expert_feedback_note: null as any,
          });
        }
      }

      recommendationRepository.saveRecommendations(taskId, allRecs);
      // 已前置校验状态为 awaiting_offline_result，此处流转应成功；仍校验返回值，
      // 避免并发改状态时静默失败却回报成功（与 D1/D4 加固同口径）。
      const moved = taskStateMachine.transition(taskId, 'awaiting_expert_decision' as any, operatorName);
      if (!moved) {
        return { ok: false, errorCode: 'TRANSITION_REJECTED',
          error: '建议已保存，但任务状态流转失败（可能已被并发改动），请刷新后重试' };
      }
      return { ok: true, rec_count: allRecs.length, file_count: texts.length };
    } catch (e: any) {
      log.error(`[task:importOfflineResult] 导入失败: ${e}`);
      return { ok: false, error: '离线结果导入失败，请确认文件格式符合 CDPR1 规范' };
    }
  });

  // M-7 修复（2026-07-11）：本地任务笔记落审计日志（供分析时检索）。
  // 此前渲染层直调不存在的 audit:writeAuditLog 幽灵通道且异常被吞，笔记审计从未写成功。
  // 审计写入不向渲染层开放通用接口（防伪造），此处为窄用途通道：
  // action_code 服务端固定、操作者取服务端当前登录用户，渲染层只控制笔记内容与类型。
  ipcMain.handle('task:saveLocalNotes', (_event, taskId: number, notes: string, noteType?: string) => {
    const tid = parseInt(String(taskId), 10);
    if (!tid || typeof notes !== 'string' || !notes.trim()) {
      return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, '任务 ID 与笔记内容不能为空');
    }
    auditRepository.writeAuditLog({
      action_code: 'LOCAL_TASK_NOTES_SAVED',
      action_target_type: 'analysis_task',
      action_target_id: tid,
      operator_name: opName(),
      detail_json: JSON.stringify({
        notes: notes.slice(0, 20000),
        note_type: typeof noteType === 'string' && noteType ? noteType : 'other',
      }),
    });
    return ipcOk(true);
  });
}
