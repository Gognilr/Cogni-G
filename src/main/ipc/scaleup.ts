/**
 * V4.0 scaleup:* 命名空间（研发放大推演中心，B1–B5 承载）
 *
 * 本文件当前承载：
 *   B1 项目/三级档案 CRUD（写需 scaleup.edit）
 *   B2 scaleup:run（写 scaleup_runs，需 scaleup.edit）/ scaleup:listRuns（免）
 *   B4 scaleup:assessEcon（写 scaleup_runs.econ_json，需 scaleup.edit）。
 * B3 风险、B5 拓扑差异由后续卡片在此续写。
 *
 * 鉴权：写操作走独立会话级 op `scaleup.edit`（仿 event.edit，8h reusable），
 *   不复用离页即失效的 graph.edit（复核方案 §5.0.2）。
 */
import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { getDatabase } from '../database';
import { capabilityManager } from '../ipc-capabilities';
import { licenseService } from '../../services/license-service';
import { scaleupService } from '../../services/scaleup-service';
import { scaleupFieldMappingService } from '../../services/scaleup-field-mapping-service';
import { scaleupDeductionService } from '../../services/scaleup-deduction-service';
import { getDeductionReport, listDeductionReports, buildDeductionReport } from '../../services/scaleup-deduction-report';
import { mechanismCorrelationService } from '../../services/mechanism-correlation-service';
import { ipcOk, ipcErr } from '../ipc-result';
import { executePolicy, parseIpcInput } from '../ipc-policy';
import { z } from 'zod';

export function registerScaleupHandlers(ctx: IpcContext): void {

  type BasisTask = { id: number; task_code: string; task_name: string; created_at: string };

  function listAccessibleLevelTasks(projectId: number, level: string, qualifiedOnly: boolean, limit: number): BasisTask[] {
    const actor = ctx.currentUser();
    const qualificationSql = qualifiedOnly ? `
      AND t.task_status IN ('result_generated','awaiting_expert_decision','decision_finalized','awaiting_feedback','feedback_completed','reviewing','review_completed','archived')
      AND (
        EXISTS (SELECT 1 FROM task_process_metric_values v WHERE v.task_id=t.id AND v.actual_value IS NOT NULL)
        OR EXISTS (SELECT 1 FROM task_raw_material_metric_values v WHERE v.task_id=t.id AND v.value_number IS NOT NULL)
        OR EXISTS (SELECT 1 FROM task_product_result_values v WHERE v.task_id=t.id AND v.actual_value_number IS NOT NULL)
      )` : '';
    const ownerSql = actor.role === 'admin' ? '' : 'AND t.creator_user_id = ?';
    const params: Array<number | string> = [projectId, level];
    if (actor.role !== 'admin') params.push(actor.id);
    params.push(Math.max(1, limit));
    return getDatabase().prepare(`
      SELECT t.id, t.task_code, t.task_name, t.created_at
        FROM scaleup_levels l
        JOIN analysis_tasks t ON t.process_code = l.process_code
       WHERE l.project_id = ? AND l.level = ?
         AND l.process_code IS NOT NULL AND TRIM(l.process_code) <> ''
         ${ownerSql}
         ${qualificationSql}
    ORDER BY COALESCE(t.analysis_completed_at, t.updated_at, t.created_at) DESC, t.id DESC
       LIMIT ?
    `).all(...params) as BasisTask[];
  }

  function accessibleAutomaticTask(projectId: number, level: string, qualifiedOnly: boolean): number | undefined {
    if (ctx.currentUser().role === 'admin') return undefined;
    return listAccessibleLevelTasks(projectId, level, qualifiedOnly, 1)[0]?.id;
  }

  // V5.2 C2 收口：放大中心整页是版本档位卖点（旗舰）。服务层硬阻断——演示态（无证）放行以保持
  // V5.1「全显可用」，持有效/宽限期许可证但未含 'scaleup' 键则挡下（堵"破解 UI/直调 IPC 白嫖旗舰功能"）。
  // 读写全部 handler 一律先过此门（整页级授权），再走 scaleup.edit 密码令牌（写）与参数校验。
  function requireScaleupLicense() {
    try {
      licenseService.requireFeatureIfLicensed('scaleup');
      return null;
    } catch (e) {
      return ipcErr('LICENSE_REQUIRED', (e as Error).message);
    }
  }

  function requireScaleupToken(token?: string) {
    try {
      capabilityManager.verify(token || '', 'scaleup.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  /**
   * 许可证守卫的抛出形态。抽成独立函数而不是在每个 handler 里就地拼错误对象：
   * `ipc-new-handler-gate` 规则③禁止在 handler 体内手搓带 errorCode 却缺 messageCode 的
   * 裸对象——那会绕过 ipcErr 工厂给 messageCode 的默认值，使前端拿不到可本地化的原因码。
   */
  function throwIfUnlicensed(): never | void {
    const err = requireScaleupLicense();
    if (err) throw Object.assign(new Error(err.errorMsg), { errorCode: err.errorCode, messageCode: err.errorCode });
  }

  /** V5.4 M2：机理关联式库（读取免 token，写复用 scaleup.edit）。 */
  ipcMain.handle('mechanism:list', (_event, processCode?: unknown) => {
    const licErr = requireScaleupLicense(); if (licErr) return licErr;
    try { return ipcOk(mechanismCorrelationService.list(typeof processCode === 'string' ? processCode : undefined)); }
    catch (e) { return ipcErr('LIST_FAILED', (e as Error).message); }
  });
  ipcMain.handle('mechanism:save', (_event, params: unknown, token?: string) => {
    const licErr = requireScaleupLicense(); if (licErr) return licErr;
    const authErr = requireScaleupToken(token); if (authErr) return authErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    try { return ipcOk(mechanismCorrelationService.save(params as Record<string, unknown>)); }
    catch (e) { return ipcErr('SAVE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('mechanism:delete', (_event, id: unknown, token?: string) => {
    const licErr = requireScaleupLicense(); if (licErr) return licErr;
    const authErr = requireScaleupToken(token); if (authErr) return authErr;
    const parsed = parseInt(String(id), 10); if (!isFinite(parsed)) return ipcErr('INVALID_PARAM', 'id 不合法');
    try { return ipcOk(mechanismCorrelationService.delete(parsed)); }
    catch (e) { return ipcErr('DELETE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('mechanism:resetBuiltins', (_event, token?: string) => {
    const licErr = requireScaleupLicense(); if (licErr) return licErr;
    const authErr = requireScaleupToken(token); if (authErr) return authErr;
    try { return ipcOk({ restored: mechanismCorrelationService.resetBuiltins() }); }
    catch (e) { return ipcErr('RESET_FAILED', (e as Error).message); }
  });

  /** B1：放大项目列表（只读，免 token） */
  ipcMain.handle('scaleup:listProjects', () => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('AUTH_REQUIRED', (e as Error).message); }
    try {
      return ipcOk(scaleupService.listProjects());
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** B1：放大项目详情（含 lab/pilot/prod 三级档案，只读，免 token） */
  ipcMain.handle('scaleup:getProject', (_event, projectId: unknown) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid)) return ipcErr('INVALID_PARAM', 'projectId 不合法');
    ctx.assertEntityAccess('project', pid, 'read');
    try {
      const project = scaleupService.getProject(pid);
      if (!project) return ipcErr('NOT_FOUND', `放大项目 ${pid} 不存在`);
      return ipcOk(project);
    } catch (e) {
      return ipcErr('GET_FAILED', (e as Error).message);
    }
  });

  /** U8：生命周期菜单预览。执行删除/归档时服务层仍会再次核验事实证据。 */
  ipcMain.handle('scaleup:getDeletionDisposition', (_event, projectId: unknown) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const parsed = parseIpcInput(z.coerce.number().int().positive(), projectId);
    if (!parsed.ok) return parsed.result;
    const pid = parsed.data;
    ctx.assertEntityAccess('project', pid, 'read');
    try {
      return ipcOk(scaleupService.getDeletionDisposition(pid));
    } catch (e) {
      return ipcErr('GET_DELETION_DISPOSITION_FAILED', (e as Error).message);
    }
  });

  /** V5.1 S1：项目驾驶舱聚合（只读，免 token）。 */
  ipcMain.handle('scaleup:projectSummary', (_event, projectId: unknown) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid)) return ipcErr('INVALID_PARAM', 'projectId 不合法');
    ctx.assertEntityAccess('project', pid, 'read');
    try {
      const summary = scaleupService.getProjectSummary(pid);
      if (!summary) return ipcErr('NOT_FOUND', `放大项目 ${pid} 不存在`);
      return ipcOk(summary);
    } catch (e) {
      return ipcErr('SUMMARY_FAILED', (e as Error).message);
    }
  });

  /**
   * V5.1 S3：from 级绑定工艺任务字段实际值（只读，免 token）。
   * V5.3 T1：可选第 3 参 taskId——指定基准任务时按归属校验后用该任务取值，未传维持"最近任务"。
   */
  ipcMain.handle('scaleup:getLevelCurrentValues', (_event, projectId: unknown, fromLevel: unknown, taskId?: unknown) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid)) return ipcErr('INVALID_PARAM', 'projectId 不合法');
    ctx.assertEntityAccess('project', pid, 'read');
    let tid: number | undefined;
    if (taskId !== undefined && taskId !== null && String(taskId) !== '') {
      const parsed = parseInt(String(taskId), 10);
      if (!isFinite(parsed)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
      tid = parsed;
      ctx.assertEntityAccess('task', tid, 'read');
    } else {
      tid = accessibleAutomaticTask(pid, String(fromLevel || ''), false);
      if (ctx.currentUser().role !== 'admin' && tid === undefined) {
        return ipcErr('CURRENT_VALUES_FAILED', '当前用户在该级工艺下无可访问任务');
      }
    }
    try {
      return ipcOk(scaleupService.getLevelCurrentValues(pid, String(fromLevel || ''), tid));
    } catch (e) {
      return ipcErr('CURRENT_VALUES_FAILED', (e as Error).message);
    }
  });

  /** V5.3 T1：from 级绑定工艺最近 20 个任务，供 UI 选择推演基准批次（只读，免 token）。 */
  ipcMain.handle('scaleup:listBasisTasks', (_event, projectId: unknown, fromLevel: unknown) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid)) return ipcErr('INVALID_PARAM', 'projectId 不合法');
    ctx.assertEntityAccess('project', pid, 'read');
    try {
      if (ctx.currentUser().role === 'admin') {
        return ipcOk(scaleupService.listBasisTasks(pid, String(fromLevel || '')));
      }
      return ipcOk(listAccessibleLevelTasks(pid, String(fromLevel || ''), true, 20));
    } catch (e) {
      return ipcErr('LIST_BASIS_TASKS_FAILED', (e as Error).message);
    }
  });

  /** B1：新建放大项目（写，需 scaleup.edit） */
  ipcMain.handle('scaleup:createProject', (_event, params: unknown, token?: string) => {
    // 保留本 registrar 的显式许可证→token 顺序，兼容既有安全审计；executePolicy 作为统一第二道入口。
    const licErr = requireScaleupLicense(); if (licErr) return licErr;
    const authErr = requireScaleupToken(token); if (authErr) return authErr;
    return executePolicy(ctx, 'scaleup:createProject', token, params,
      z.object({ name: z.string().trim().min(1).optional(), description: z.string().nullable().optional(), status: z.string().optional() }).passthrough(),
      data => scaleupService.createProject(data), { licenseGuard: () => { const err = requireScaleupLicense(); if (err) throw Object.assign(new Error(err.errorMsg), { errorCode: err.errorCode }); } });
  });

  /** B1：新建/更新三级档案（写，需 scaleup.edit） */
  ipcMain.handle('scaleup:upsertLevel', (_event, params: unknown, token?: string) => {
    return executePolicy(ctx, 'scaleup:upsertLevel', token, params,
      z.object({ project_id: z.number().int().positive(), level: z.string().trim().min(1), process_code: z.string().nullable().optional(), scale_basis: z.unknown().optional(), scale_basis_json: z.unknown().optional(), dataset_note: z.string().nullable().optional() }).passthrough(),
      data => scaleupService.upsertLevel(data), {
        licenseGuard: () => { const err = requireScaleupLicense(); if (err) throw Object.assign(new Error(err.errorMsg), { errorCode: err.errorCode }); },
        entityGuard: data => { ctx.assertEntityAccess('project', data.project_id, 'write'); },
      });
  });

  /** F7：仅无事实的 active 草稿物理删除；已有事实自动转归档。 */
  ipcMain.handle('scaleup:deleteProject', (_event, projectId: unknown, token?: string) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid)) return ipcErr('INVALID_PARAM', 'projectId 不合法');
    ctx.assertEntityAccess('project', pid, 'delete');
    const authErr = requireScaleupToken(token);
    if (authErr) return authErr;
    try {
      const user = ctx.currentUser();
      return ipcOk(scaleupService.deleteProject(pid, { userId: user.id, name: user.display_name || user.username, role: user.role }));
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });

  /** V5.5 W5：active → completed。完成前服务层逐条核验实测回录与风险评估齐套。 */
  ipcMain.handle('scaleup:completeProject', (_event, projectId: unknown, token?: string) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid) || pid <= 0) return ipcErr('INVALID_PARAM', 'projectId 不合法');
    ctx.assertEntityAccess('project', pid, 'execute');
    const authErr = requireScaleupToken(token);
    if (authErr) return authErr;
    try {
      const user = ctx.currentUser();
      return ipcOk(scaleupService.completeProject(pid, {
        userId: user.id, name: user.display_name || user.username, role: user.role,
      }));
    } catch (e) {
      const err = e as Error & { code?: string };
      return ipcErr(err.code || 'COMPLETE_PROJECT_FAILED', err.message);
    }
  });

  /** V5.5 W5：completed → archived。归档后服务层阻断任何新推演。 */
  ipcMain.handle('scaleup:archiveProject', (_event, projectId: unknown, token?: string) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid) || pid <= 0) return ipcErr('INVALID_PARAM', 'projectId 不合法');
    ctx.assertEntityAccess('project', pid, 'execute');
    const authErr = requireScaleupToken(token);
    if (authErr) return authErr;
    try {
      const user = ctx.currentUser();
      return ipcOk(scaleupService.archiveProject(pid, {
        userId: user.id, name: user.display_name || user.username, role: user.role,
      }));
    } catch (e) {
      const err = e as Error & { code?: string };
      return ipcErr(err.code || 'ARCHIVE_PROJECT_FAILED', err.message);
    }
  });

  /** B2：执行放大推演（写 scaleup_runs，✔ scaleup.edit） */
  ipcMain.handle('scaleup:run', async (_event, params: unknown, token?: string) => {
    return executePolicy(ctx, 'scaleup:run', token, params,
      z.object({ project_id: z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]), from_level: z.string().trim().min(1), to_level: z.string().trim().min(1), operating_point: z.record(z.unknown()).optional(), basis_task_id: z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]).nullable().optional() }),
      async data => {
        const projectId = parseInt(String(data.project_id), 10);
        const fromLevel = data.from_level.trim();
        const toLevel = data.to_level.trim();
        if (fromLevel === toLevel) throw Object.assign(new Error('from_level/to_level 不合法'), { errorCode: 'INVALID_PARAM' });
        let basisTaskId = data.basis_task_id == null ? undefined : parseInt(String(data.basis_task_id), 10);
        if (basisTaskId === undefined && ctx.currentUser().role !== 'admin') {
          basisTaskId = accessibleAutomaticTask(projectId, fromLevel, true);
          if (basisTaskId === undefined) throw Object.assign(new Error('当前用户在该级工艺下无可用基准任务'), { errorCode: 'BASIS_TASK_NOT_FOUND' });
        }
        const operatingPoint: Record<string, number> = {};
        if (data.operating_point) {
          for (const [fc, v] of Object.entries(data.operating_point)) {
            const num = parseFloat(String(v));
            if (fc && isFinite(num)) operatingPoint[fc] = num;
          }
        }
        const res = await scaleupService.runScaleup(projectId, fromLevel, toLevel, operatingPoint, basisTaskId);
        if (!res.ok) throw Object.assign(new Error(res.error || '放大推演失败'), { errorCode: 'SCALEUP_FAILED' });
        return res;
      }, {
        licenseGuard: () => { const err = requireScaleupLicense(); if (err) throw Object.assign(new Error(err.errorMsg), { errorCode: err.errorCode }); },
        entityGuard: data => {
          const projectId = parseInt(String(data.project_id), 10);
          ctx.assertEntityAccess('project', projectId, 'execute');
          if (data.basis_task_id !== undefined && data.basis_task_id !== null) {
            ctx.assertEntityAccess('task', parseInt(String(data.basis_task_id), 10), 'read');
          }
          // 自动基准任务必须在 token 前解析并锁定，避免服务层退回全局最近任务。
          if (data.basis_task_id == null && ctx.currentUser().role !== 'admin') {
            const taskId = accessibleAutomaticTask(projectId, data.from_level, true);
            if (taskId === undefined) throw Object.assign(new Error('当前用户在该级工艺下无可用基准任务'), { errorCode: 'BASIS_TASK_NOT_FOUND' });
            data.basis_task_id = taskId;
          }
        },
      });
  });

  /** B2：推演记录回看（只读，免 token） */
  ipcMain.handle('scaleup:listRuns', (_event, projectId: unknown) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid)) return ipcErr('INVALID_PARAM', 'projectId 不合法');
    ctx.assertEntityAccess('project', pid, 'read');
    try {
      return ipcOk(scaleupService.listRuns(pid));
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** V5.4 D1：更新单条推演的人工族标签（写，需 scaleup.edit）。 */
  ipcMain.handle('scaleup:setFamilyTag', (_event, runId: unknown, tag: unknown, token?: string) => {
    const licErr = requireScaleupLicense(); if (licErr) return licErr;
    const rid = parseInt(String(runId), 10);
    if (!isFinite(rid) || rid <= 0) return ipcErr('INVALID_PARAM', 'run_id 不合法');
    ctx.assertEntityAccess('scaleup_run', rid, 'write');
    const authErr = requireScaleupToken(token); if (authErr) return authErr;
    try { return ipcOk(scaleupService.setFamilyTag(rid, tag)); }
    catch (e) { return ipcErr('SET_FAMILY_TAG_FAILED', (e as Error).message); }
  });

  /** V5.4 D1：读取已有族标签，projectId 可选。 */
  ipcMain.handle('scaleup:listFamilyTags', (_event, projectId?: unknown) => {
    const licErr = requireScaleupLicense(); if (licErr) return licErr;
    let pid: number | undefined;
    if (projectId !== undefined && projectId !== null && String(projectId) !== '') {
      pid = parseInt(String(projectId), 10);
      if (!Number.isFinite(pid) || pid <= 0) return ipcErr('INVALID_PARAM', 'projectId 不合法');
      ctx.assertEntityAccess('project', pid, 'read');
    } else {
      try { ctx.requireAuth(); } catch (e) { return ipcErr('AUTH_REQUIRED', (e as Error).message); }
    }
    try { return ipcOk(scaleupService.listFamilyTags(pid)); }
    catch (e) { return ipcErr('LIST_FAMILY_TAGS_FAILED', (e as Error).message); }
  });

  /** V5.4 D1：只读族聚合，projectId 可选。 */
  ipcMain.handle('scaleup:familySummary', (_event, projectId?: unknown) => {
    const licErr = requireScaleupLicense(); if (licErr) return licErr;
    let pid: number | undefined;
    if (projectId !== undefined && projectId !== null && String(projectId) !== '') {
      pid = parseInt(String(projectId), 10);
      if (!Number.isFinite(pid) || pid <= 0) return ipcErr('INVALID_PARAM', 'projectId 不合法');
      ctx.assertEntityAccess('project', pid, 'read');
    } else {
      try { ctx.requireAuth(); } catch (e) { return ipcErr('AUTH_REQUIRED', (e as Error).message); }
    }
    try { return ipcOk(scaleupService.getFamilySummary(pid)); }
    catch (e) { return ipcErr('FAMILY_SUMMARY_FAILED', (e as Error).message); }
  });

  // ── V6.4 Q1：跨装置口径披露与级别间字段映射 ───────────────────────────────
  // 纪律：建议（SUGGESTED）只是候选，绝不进入计算；只有人工确认（CONFIRMED，DB 强制
  // 带确认人与确认时刻）才被推演取用。因此四个写通道全部要 scaleup.edit token。

  /** Q1-A：读取某次推演固化的跨装置口径披露 + 内容哈希校验结果（只读，免 token）。 */
  ipcMain.handle('scaleup:crossScope', (_event, runId: unknown) => {
    const licErr = requireScaleupLicense(); if (licErr) return licErr;
    const parsed = parseIpcInput(z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]), runId);
    if (!parsed.ok) return parsed.result;
    const rid = parseInt(String(parsed.data), 10);
    ctx.assertEntityAccess('scaleup_run', rid, 'read');
    try {
      return ipcOk({
        cross_scope: scaleupService.getCrossScope(rid),
        verification: scaleupService.verifyCrossScopeHash(rid),
      });
    } catch (e) { return ipcErr('CROSS_SCOPE_READ_FAILED', (e as Error).message); }
  });

  /** Q1-B：列出某工艺对的全部映射（含建议/已确认/已否决，只读，免 token）。 */
  ipcMain.handle('scaleup:listFieldMappings', (_event, input: unknown) => {
    const licErr = requireScaleupLicense(); if (licErr) return licErr;
    const parsed = parseIpcInput(
      z.object({ from_process_code: z.string().trim().min(1), to_process_code: z.string().trim().min(1) }),
      input,
    );
    if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('AUTH_REQUIRED', (e as Error).message); }
    try {
      return ipcOk({
        mappings: scaleupFieldMappingService.listMappings(parsed.data.from_process_code, parsed.data.to_process_code),
        counts: scaleupFieldMappingService.countByStatus(parsed.data.from_process_code, parsed.data.to_process_code),
        from_field_codes: scaleupFieldMappingService.processFieldCodes(parsed.data.from_process_code),
        to_field_codes: scaleupFieldMappingService.processFieldCodes(parsed.data.to_process_code),
      });
    } catch (e) { return ipcErr('LIST_FIELD_MAPPINGS_FAILED', (e as Error).message); }
  });

  /** Q1-B：按 field_dictionary 语义生成建议。只写 SUGGESTED，不改任何已有行。 */
  ipcMain.handle('scaleup:suggestFieldMappings', (_event, input: unknown, token?: string) => {
    return executePolicy(ctx, 'scaleup:suggestFieldMappings', token, input,
      z.object({
        project_id: z.number().int().positive(),
        from_process_code: z.string().trim().min(1),
        to_process_code: z.string().trim().min(1),
      }),
      data => scaleupFieldMappingService.suggestMappings(data.from_process_code, data.to_process_code), {
        licenseGuard: throwIfUnlicensed,
        entityGuard: data => { ctx.assertEntityAccess('project', data.project_id, 'write'); },
      });
  });

  /** Q1-B：人工确认一条映射。确认人取服务端会话，不接受前端传入。 */
  ipcMain.handle('scaleup:confirmFieldMapping', (_event, input: unknown, token?: string) => {
    return executePolicy(ctx, 'scaleup:confirmFieldMapping', token, input,
      z.object({ project_id: z.number().int().positive(), mapping_id: z.number().int().positive() }),
      data => {
        const user = ctx.currentUser();
        return scaleupFieldMappingService.confirmMapping(data.mapping_id, { userId: user.id, name: user.display_name || user.username });
      }, {
        licenseGuard: throwIfUnlicensed,
        entityGuard: data => { ctx.assertEntityAccess('project', data.project_id, 'write'); },
      });
  });

  /** Q1-B：人工否决一条映射（保留行以抑制重复建议）。 */
  ipcMain.handle('scaleup:rejectFieldMapping', (_event, input: unknown, token?: string) => {
    return executePolicy(ctx, 'scaleup:rejectFieldMapping', token, input,
      z.object({ project_id: z.number().int().positive(), mapping_id: z.number().int().positive() }),
      data => {
        const user = ctx.currentUser();
        return scaleupFieldMappingService.rejectMapping(data.mapping_id, { userId: user.id, name: user.display_name || user.username });
      }, {
        licenseGuard: throwIfUnlicensed,
        entityGuard: data => { ctx.assertEntityAccess('project', data.project_id, 'write'); },
      });
  });

  /** Q1-B：人工指定一条映射（用于自动建议给不出唯一答案的字段），落地即已确认。 */
  ipcMain.handle('scaleup:setFieldMapping', (_event, input: unknown, token?: string) => {
    return executePolicy(ctx, 'scaleup:setFieldMapping', token, input,
      z.object({
        project_id: z.number().int().positive(),
        from_process_code: z.string().trim().min(1),
        to_process_code: z.string().trim().min(1),
        from_field_code: z.string().trim().min(1),
        to_field_code: z.string().trim().min(1),
        note: z.string().nullable().optional(),
      }),
      data => {
        const user = ctx.currentUser();
        return scaleupFieldMappingService.upsertManualMapping(data, { userId: user.id, name: user.display_name || user.username });
      }, {
        licenseGuard: throwIfUnlicensed,
        entityGuard: data => { ctx.assertEntityAccess('project', data.project_id, 'write'); },
      });
  });

  /**
   * V5.3 T4：组装单条放大可行性报告（含已国际化 HTML）。
   * 文件写出仍复用 report:exportPdf / report:exportDoc，避免重复建设导出栈。
   */
  ipcMain.handle('scaleup:exportFeasibilityReport', (_event, runId: unknown) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('AUTH_REQUIRED', (e as Error).message); }
    const rid = parseInt(String(runId), 10);
    if (!isFinite(rid)) return ipcErr('INVALID_PARAM', 'runId 不合法');
    ctx.assertEntityAccess('scaleup_run', rid, 'export');
    try {
      return ipcOk(scaleupService.buildFeasibilityReport(rid));
    } catch (e) {
      return ipcErr('EXPORT_REPORT_FAILED', (e as Error).message);
    }
  });

  /** B4：放大经济性评估（写 econ_json，需 scaleup.edit；价格/毛利仅本地展示） */
  ipcMain.handle('scaleup:assessEcon', (_event, params: unknown, token?: string) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const runId = parseInt(String((params as { run_id?: unknown }).run_id), 10);
    if (!Number.isFinite(runId) || runId <= 0) return ipcErr('INVALID_PARAM', 'run_id 不合法');
    ctx.assertEntityAccess('scaleup_run', runId, 'write');
    const authErr = requireScaleupToken(token);
    if (authErr) return authErr;
    try {
      return ipcOk(scaleupService.assessEcon(params as {
        run_id?: number;
        book_id?: unknown;
        investment_cny?: unknown;
        annual_factor?: unknown;
      }));
    } catch (e) {
      return ipcErr('ECON_FAILED', (e as Error).message);
    }
  });

  /**
   * B3：放大风险量化评估（写 risk_json，需 scaleup.edit）。
   * 失败概率/设备越限/预期损失为本地离线核算；参数敏感度需 ML 在线且勾选 ≤20 字段子集。
   */
  ipcMain.handle('scaleup:assessRisk', async (_event, params: unknown, token?: string) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const runId = parseInt(String((params as { run_id?: unknown }).run_id), 10);
    if (!Number.isFinite(runId) || runId <= 0) return ipcErr('INVALID_PARAM', 'run_id 不合法');
    ctx.assertEntityAccess('scaleup_run', runId, 'execute');
    const authErr = requireScaleupToken(token);
    if (authErr) return authErr;
    try {
      return ipcOk(await scaleupService.assessRisk(params as {
        run_id?: number;
        trial_cost_cny?: unknown;
        sensitivity_fields?: unknown;
      }));
    } catch (e) {
      return ipcErr('RISK_FAILED', (e as Error).message);
    }
  });

  /** O3#2②：全局敏感度筛查（只读，不落库，免 token）。默认 Morris（≤200 调用）；V5.3 W2 增 method='sobol' 受限模式（≤4 字段、≤300 调用） */
  ipcMain.handle('scaleup:globalSensitivity', async (_event, params: unknown) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const runId = parseInt(String((params as { run_id?: unknown }).run_id), 10);
    if (!Number.isFinite(runId) || runId <= 0) return ipcErr('INVALID_PARAM', 'run_id 不合法');
    ctx.assertEntityAccess('scaleup_run', runId, 'execute');
    try {
      return ipcOk(await scaleupService.assessGlobalSensitivity(params as {
        run_id?: number;
        fields?: unknown;
        trajectories?: unknown;
        step_fraction?: unknown;
        seed?: unknown;
        method?: unknown;
      }));
    } catch (e) {
      return ipcErr('SENSITIVITY_FAILED', (e as Error).message);
    }
  });

  /** V5.3 T2：回录推演实测值（写 actual_json/verified_at，需 scaleup.edit） */
  ipcMain.handle('scaleup:recordActuals', (_event, params: unknown, token?: string) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as { run_id?: unknown; actuals?: unknown };
    const runId = parseInt(String(p.run_id), 10);
    if (!Number.isFinite(runId) || runId <= 0) return ipcErr('INVALID_PARAM', 'run_id 不合法');
    ctx.assertEntityAccess('scaleup_run', runId, 'write');
    if (!p.actuals || typeof p.actuals !== 'object' || Array.isArray(p.actuals)) return ipcErr('INVALID_PARAM', 'actuals 不合法');
    for (const value of Object.values(p.actuals as Record<string, unknown>)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const source = value as Record<string, unknown>;
      if (source.source_task_id !== undefined && source.source_task_id !== null && String(source.source_task_id).trim() !== '') {
        const sourceTaskId = parseInt(String(source.source_task_id), 10);
        if (!Number.isFinite(sourceTaskId) || sourceTaskId <= 0) return ipcErr('INVALID_PARAM', 'source_task_id 不合法');
        ctx.assertEntityAccess('task', sourceTaskId, 'read');
      }
      // V6.0 Q4：实验中心退役，source_measurement_id / measurement 实体访问校验一并摘除；
      // 回录来源仅保留手工录入与 task 产品结果口径（source_task_id 走 task 访问校验）。
    }
    const authErr = requireScaleupToken(token);
    if (authErr) return authErr;
    try {
      return ipcOk(scaleupService.recordActuals(params as { run_id?: unknown; actuals?: unknown }));
    } catch (e) {
      return ipcErr('RECORD_ACTUALS_FAILED', (e as Error).message);
    }
  });

  /** V5.3 T2：取 to 级工艺任务产品结果值作候选实测值（只读，免 token） */
  ipcMain.handle('scaleup:getActualCandidates', (_event, runId: unknown, taskId?: unknown) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const rid = parseInt(String(runId), 10);
    if (!isFinite(rid)) return ipcErr('INVALID_PARAM', 'run_id 不合法');
    ctx.assertEntityAccess('scaleup_run', rid, 'read');
    let tid: number | undefined;
    if (taskId !== undefined && taskId !== null && String(taskId) !== '') {
      const parsed = parseInt(String(taskId), 10);
      if (!isFinite(parsed)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
      tid = parsed;
      ctx.assertEntityAccess('task', tid, 'read');
    } else if (ctx.currentUser().role !== 'admin') {
      const run = getDatabase().prepare('SELECT project_id, to_level FROM scaleup_runs WHERE id = ?').get(rid) as { project_id: number; to_level: string } | undefined;
      if (!run) return ipcErr('ENTITY_NOT_FOUND', '放大推演不存在');
      tid = accessibleAutomaticTask(Number(run.project_id), String(run.to_level), false);
      if (tid === undefined) return ipcErr('ACTUAL_CANDIDATES_FAILED', '当前用户在目标级工艺下无可访问任务');
    }
    try {
      return ipcOk(scaleupService.getActualCandidates(rid, tid));
    } catch (e) {
      return ipcErr('ACTUAL_CANDIDATES_FAILED', (e as Error).message);
    }
  });

  // ── V6.8 S4-2a（R24）：放大推演任务 scaleupDeduction:* ──────────────────────────────────
  // 三个通道都：登录 + 许可门（requireScaleupLicense 同口径）+ 严格 schema（多余字段一律拒收）+ 项目归属；
  // 建任务另需 scaleup.edit 令牌，发起人只取主进程会话，不接受前端传入。
  const DeductionInputSchema = z.object({
    project_id: z.number().int().positive(),
    from_level: z.enum(['lab', 'pilot', 'prod']),
    to_level: z.enum(['lab', 'pilot', 'prod']),
    base_task_id: z.number().int().positive(),
  }).strict();

  ipcMain.handle('scaleupDeduction:assess', (_event, input: unknown) => {
    return executePolicy(ctx, 'scaleupDeduction:assess', undefined, input, DeductionInputSchema,
      data => scaleupDeductionService.assess(data), {
        licenseGuard: throwIfUnlicensed,
        entityGuard: data => {
          ctx.assertEntityAccess('project', data.project_id, 'read');
          ctx.assertEntityAccess('task', data.base_task_id, 'read');
        },
      });
  });

  ipcMain.handle('scaleupDeduction:create', (_event, input: unknown, token?: string) => {
    return executePolicy(ctx, 'scaleupDeduction:create', token, input, DeductionInputSchema,
      data => {
        const user = ctx.currentUser();
        return scaleupDeductionService.create(data, { userId: user.id, name: user.display_name || user.username });
      }, {
        licenseGuard: throwIfUnlicensed,
        entityGuard: data => {
          ctx.assertEntityAccess('project', data.project_id, 'write');
          ctx.assertEntityAccess('task', data.base_task_id, 'read');
        },
      });
  });

  ipcMain.handle('scaleupDeduction:list', (_event, input: unknown) => {
    return executePolicy(ctx, 'scaleupDeduction:list', undefined, input, z.object({ project_id: z.number().int().positive() }).strict(),
      data => scaleupDeductionService.listByProject(data.project_id), {
        licenseGuard: throwIfUnlicensed,
        entityGuard: data => { ctx.assertEntityAccess('project', data.project_id, 'read'); },
      });
  });

  ipcMain.handle('scaleupDeduction:basisTasks', (_event, input: unknown) => {
    return executePolicy(ctx, 'scaleupDeduction:basisTasks', undefined, input,
      z.object({ project_id: z.number().int().positive(), from_level: z.enum(['lab', 'pilot', 'prod']) }).strict(),
      data => scaleupDeductionService.listBasisTasks(data.project_id, data.from_level), {
        licenseGuard: throwIfUnlicensed,
        entityGuard: data => { ctx.assertEntityAccess('project', data.project_id, 'read'); },
      });
  });

  // V6.8 S4-2c（S4 方案 §3.8）：「报告与实测」只读汇总 + 可导出报告。
  // report 按项目（报告页列表）或按任务（反馈弹窗取建议条目）二选一；不写任何表，实测回录走既有执行反馈。
  ipcMain.handle('scaleupDeduction:report', (_event, input: unknown) => {
    return executePolicy(ctx, 'scaleupDeduction:report', undefined, input,
      z.object({ project_id: z.number().int().positive().optional(), task_id: z.number().int().positive().optional() }).strict()
        .refine(v => (v.project_id === undefined) !== (v.task_id === undefined), '须且只能指定项目或任务之一'),
      data => {
        if (data.task_id !== undefined) {
          const report = getDeductionReport(data.task_id);
          if (!report) throw new Error('该任务不是放大推演任务');
          return report;
        }
        return listDeductionReports(data.project_id as number);
      }, {
        licenseGuard: throwIfUnlicensed,
        entityGuard: data => {
          if (data.task_id !== undefined) ctx.assertEntityAccess('task', data.task_id, 'read');
          else ctx.assertEntityAccess('project', data.project_id as number, 'read');
        },
      });
  });

  ipcMain.handle('scaleupDeduction:exportReport', (_event, input: unknown) => {
    return executePolicy(ctx, 'scaleupDeduction:exportReport', undefined, input, z.object({ task_id: z.number().int().positive() }).strict(),
      data => buildDeductionReport(data.task_id), {
        licenseGuard: throwIfUnlicensed,
        entityGuard: data => { ctx.assertEntityAccess('task', data.task_id, 'export'); },
      });
  });

  /** B5：三级图谱拓扑差异对比（只读，免 token） */
  ipcMain.handle('scaleup:diffTopology', (_event, projectId: unknown, levelA: unknown, levelB: unknown) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid)) return ipcErr('INVALID_PARAM', 'projectId 不合法');
    ctx.assertEntityAccess('project', pid, 'read');
    try {
      return ipcOk(scaleupService.diffTopology(pid, String(levelA || ''), String(levelB || '')));
    } catch (e) {
      return ipcErr('DIFF_FAILED', (e as Error).message);
    }
  });
}
