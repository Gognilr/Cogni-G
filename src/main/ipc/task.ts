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
import { parseIpcInput } from '../ipc-policy';
import { z } from 'zod';
import crypto from 'crypto';
import { semanticHashRef } from '../../shared/contracts/canonical-hash';
import { ruleEngineService } from '../../services/rule-engine-service';
import { recommendationVerifier } from '../../services/recommendation-verifier';
import { taskContextBuilder } from '../../services/task-context-builder';
import { runManifestService } from '../../services/run-manifest-service';
import { stableContentSha256, workflowService } from '../../services/workflow-service';
import { productionBatchTaskService } from '../../services/production-batch-task-service';
import { isProductionMode } from '../../services/runtime-mode-service';
import { TaskType, ConfidentialityLevel } from '../../shared/enums';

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
    const productionBatchId = typeof params?.production_batch_id === 'string'
      ? params.production_batch_id.trim()
      : '';
    if (productionBatchId) {
      if (!cu) return ipcErr('UNAUTHORIZED', '未认证，请先登录');
      try {
        ctx.assertEntityAccess('production_batch', productionBatchId, 'execute');
      } catch (error) {
        return ipcErr((error as { errorCode?: string }).errorCode || 'ENTITY_ACCESS_DENIED', (error as Error).message);
      }
      if (isProductionMode(getDatabase())) {
        return ipcErr(
          'PRODUCTION_BATCH_TASK_CONTROLLED_PATH_REQUIRED',
          '生产模式下必须通过受控的“从生产批次创建任务”入口生成上下文、血缘并显式分派责任人/执行人',
        );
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
    // P0-A3：cycle_id 存在性校验——不存在则降级为 null（不阻断建任务，符合降级哲学）
    if (params && params.cycle_id != null) {
      if (!cycleRepository.getCycle(params.cycle_id)) {
        params = { ...params, cycle_id: null, cycle_phase_hours: null };
      }
    }
    return taskRepository.createTask(params);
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
      task_type: z.nativeEnum(TaskType).optional(),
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
      return taskRepository.listTasks({ ...(params || {}), creator_user_id: undefined, access_user_id: cu.id });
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
          return true;
        }
      }
      if (expectedStatus !== null && current.task_status !== expectedStatus) {
        throw Object.assign(new Error(`任务状态已由 ${expectedStatus} 变为 ${current.task_status}`), { errorCode: 'STATE_CONFLICT' });
      }
      let result: unknown;
      const update = () => {
        result = taskStateMachine.transition(taskId, toStatus as any, operatorName);
        if (!result) throw Object.assign(new Error(`任务状态 ${current.task_status} 不允许迁移到 ${toStatus}`), { errorCode: 'STATE_CONFLICT' });
        if (toStatus === 'archived') {
          const archived = taskRepository.archiveTask(taskId, operatorName);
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

  // 旧 archive 入口曾直接写归档表及 task_status，绕过状态机、CAS 与幂等审计。
  // 保留受控错误以防旧渲染包“假成功”；所有归档必须改走 task:transition。
  ipcMain.handle('task:archive', () => ipcErr('DEPRECATED', '请使用 task:transition 归档，并提供 expected_status 与 idempotency_key'));

  ipcMain.handle('task:listArchived', (_event, params: any) => {
    // V6.1 R3：operator 可见自己创建、负责或执行的归档任务。
    const cu = (() => { try { return ctx.currentUser(); } catch { return null; } })();
    const p = { ...(params || {}) };
    if (cu && cu.role === 'operator') {
      p.creator_user_id = undefined;
      p.access_user_id = cu.id;
    }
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
    // V6.1 R3：operator 可见自己创建、负责或执行的软归档任务。
    const cu = (() => { try { return ctx.currentUser(); } catch { return null; } })();
    const p = { ...(params || {}) };
    if (cu && cu.role === 'operator') {
      p.creator_user_id = undefined;
      p.access_user_id = cu.id;
    }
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
      const allRecs: Parameters<typeof recommendationRepository.saveRecommendations>[1] = [];
      const sourceFiles: Array<Record<string, unknown>> = [];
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
        if (processCode !== _task.process_code) {
          return rejectEvidence('PROCESS_MISMATCH', '离线结果 process_code 与任务不一致', ['OFFLINE_PROCESS_MISMATCH'], { expected: _task.process_code, actual: processCode });
        }
        const hashMatched = [...exportHashes].some(stored => inputHash === stored || inputHash.startsWith(stored) || stored.startsWith(inputHash));
        if (!hashMatched) {
          return rejectEvidence('SOURCE_HASH_MISMATCH', '输入 Manifest Hash 与本任务已导出的 CDP 记录不匹配', ['OFFLINE_SOURCE_HASH_MISMATCH'], { input_manifest_sha256: inputHash });
        }
        const payloadSha256 = crypto.createHash('sha256').update(jsonText, 'utf8').digest('hex');
        sourceFiles.push({ payload_sha256: payloadSha256, input_manifest_sha256: inputHash, model_name: modelName, model_version: modelVersion, generated_at: parsed.generated_at ?? null });
        const rawRecs = (Array.isArray(parsed.recommendations) ? parsed.recommendations : []) as Record<string, unknown>[];
        for (const r of rawRecs) {
          globalIdx++;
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
            action_target_code: fieldCode,
            action_target_name: (r.action_target_name as string) || '',
            action_direction: ((r.action_direction as string) || 'adjust') as any,
            suggested_range_min: typeof r.suggested_range_min === 'number' && Number.isFinite(r.suggested_range_min) ? r.suggested_range_min : null,
            suggested_range_max: typeof r.suggested_range_max === 'number' && Number.isFinite(r.suggested_range_max) ? r.suggested_range_max : null,
            unit: typeof r.unit === 'string' ? r.unit : null,
            priority_level: (typeof r.priority_level === 'number' && Number.isFinite(r.priority_level) ? parseInt(String(r.priority_level), 10) : 1) as any,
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
      if (allRecs.length === 0) return rejectEvidence('NO_RECOMMENDATIONS', '离线结果没有可导入的建议', ['OFFLINE_NO_RECOMMENDATIONS']);

      let ruleResult: ReturnType<typeof ruleEngineService.checkRestoredRecommendations>;
      try {
        ruleResult = ruleEngineService.checkRestoredRecommendations(taskId, {
          recommendations: allRecs.map(rec => ({
            field_code: rec.action_target_code || undefined,
            suggested_range_min: rec.suggested_range_min ?? undefined,
            suggested_range_max: rec.suggested_range_max ?? undefined,
          })),
        });
        const globalResult = ruleEngineService.evaluateGlobalConstraints(taskId);
        if (!globalResult.passed || globalResult.determinate === false) {
          ruleResult = { passed: false, determinate: globalResult.determinate !== false, violations: [...ruleResult.violations, ...globalResult.violations], summary: `${ruleResult.summary}；${globalResult.summary}` };
        }
      } catch (ruleErr) {
        return rejectEvidence('RULE_EXECUTION_FAILED', `离线结果规则复核失败：${(ruleErr as Error).message}`, ['OFFLINE_RULE_EXECUTION_FAILED']);
      }
      if (!ruleResult.passed) {
        return rejectEvidence('RULE_VIOLATION', '离线建议违反本地安全规则，已阻断导入', ['OFFLINE_RULE_VIOLATION'], { violations: ruleResult.violations });
      }

      const taskDetail = processRepository.getTaskDetail(taskId);
      if (!taskDetail) return rejectEvidence('TASK_DETAIL_MISSING', '无法构建本地复核上下文', ['OFFLINE_TASK_CONTEXT_MISSING']);
      const rawContext = taskContextBuilder.build(taskDetail) as unknown as Record<string, unknown>;
      const baseline = getDatabase().prepare(`SELECT prediction_json FROM ml_prediction_results WHERE task_id=? ORDER BY computed_at DESC LIMIT 1`).get(taskId) as { prediction_json: string } | undefined;
      let verifierResult: Awaited<ReturnType<typeof recommendationVerifier.verifyRecommendations>>;
      try {
        verifierResult = await recommendationVerifier.verifyRecommendations(
          taskId,
          allRecs.map(rec => ({ action_target_code: rec.action_target_code, suggested_range_min: rec.suggested_range_min, suggested_range_max: rec.suggested_range_max })),
          rawContext,
          baseline ? { prediction_json: baseline.prediction_json } : null,
        );
      } catch (verifyErr) {
        return rejectEvidence('VERIFIER_EXECUTION_FAILED', `离线建议 verifier 执行失败：${(verifyErr as Error).message}`, ['OFFLINE_VERIFIER_EXECUTION_FAILED']);
      }
      if (verifierResult.verdict !== 'corroborated') {
        return rejectEvidence('VERIFIER_NOT_CORROBORATED', '离线建议未获得本地模型佐证，不进入专家决策链', ['OFFLINE_VERIFIER_NOT_CORROBORATED'], { verifier: verifierResult });
      }

      const evidence = {
        state: 'offline_verified', source_mode: 'offline_import', decision_allowed: true,
        reason_codes: ['OFFLINE_HASH_VERIFIED', 'OFFLINE_RULES_PASSED', 'OFFLINE_VERIFIER_CORROBORATED'],
        payload_sha256: sourceFiles.map(file => file.payload_sha256), verifier: verifierResult,
      };
      const db = getDatabase();
      const commit = db.transaction(() => {
        const current = taskRepository.getTaskById(taskId);
        if (!current || current.task_status !== 'awaiting_offline_result') throw new Error('STATE_CONFLICT');
        recommendationRepository.saveRecommendations(taskId, allRecs);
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
          settings: { evidence_state: 'offline_verified', source_mode: 'offline_import', decision_allowed: true, verifier: verifierResult },
          algorithmVersion: 'offline-gateway-v2',
        });
        const moved = taskStateMachine.transition(taskId, 'awaiting_expert_decision' as any, operatorName);
        if (!moved) throw new Error('STATE_CONFLICT');
        auditRepository.writeAuditLog({
          action_code: 'OFFLINE_IMPORT_VERIFIED', action_target_type: 'analysis_task', action_target_id: taskId,
          operator_name: operatorName, detail_json: JSON.stringify({ ...evidence, manifest_id: manifestId, rec_count: allRecs.length }),
        });
        return manifestId;
      });
      let manifestId: number;
      try { manifestId = commit(); }
      catch (commitErr) {
        if ((commitErr as Error).message === 'STATE_CONFLICT') return rejectEvidence('STATE_CONFLICT', '任务状态已变化，离线导入已完整回滚', ['OFFLINE_STATE_CONFLICT']);
        return rejectEvidence('ATOMIC_COMMIT_FAILED', `离线导入事务失败，已完整回滚：${(commitErr as Error).message}`, ['OFFLINE_ATOMIC_COMMIT_FAILED']);
      }
      return { ok: true, rec_count: allRecs.length, file_count: texts.length, manifest_id: manifestId, evidence };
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
