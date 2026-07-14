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
import { capabilityManager } from '../ipc-capabilities';
import { licenseService } from '../../services/license-service';
import { scaleupService } from '../../services/scaleup-service';
import { mechanismCorrelationService } from '../../services/mechanism-correlation-service';
import { ipcOk, ipcErr } from '../ipc-result';
import { executePolicy } from '../ipc-policy';
import { z } from 'zod';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerScaleupHandlers(_ctx: IpcContext): void {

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
    try {
      const project = scaleupService.getProject(pid);
      if (!project) return ipcErr('NOT_FOUND', `放大项目 ${pid} 不存在`);
      return ipcOk(project);
    } catch (e) {
      return ipcErr('GET_FAILED', (e as Error).message);
    }
  });

  /** V5.1 S1：项目驾驶舱聚合（只读，免 token）。 */
  ipcMain.handle('scaleup:projectSummary', (_event, projectId: unknown) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid)) return ipcErr('INVALID_PARAM', 'projectId 不合法');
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
    let tid: number | undefined;
    if (taskId !== undefined && taskId !== null && String(taskId) !== '') {
      const parsed = parseInt(String(taskId), 10);
      if (!isFinite(parsed)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
      tid = parsed;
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
    try {
      return ipcOk(scaleupService.listBasisTasks(pid, String(fromLevel || '')));
    } catch (e) {
      return ipcErr('LIST_BASIS_TASKS_FAILED', (e as Error).message);
    }
  });

  /** B1：新建放大项目（写，需 scaleup.edit） */
  ipcMain.handle('scaleup:createProject', (_event, params: unknown, token?: string) => {
    // 保留本 registrar 的显式许可证→token 顺序，兼容既有安全审计；executePolicy 作为统一第二道入口。
    const licErr = requireScaleupLicense(); if (licErr) return licErr;
    const authErr = requireScaleupToken(token); if (authErr) return authErr;
    return executePolicy(_ctx, 'scaleup:createProject', token, params,
      z.object({ name: z.string().trim().min(1).optional(), description: z.string().nullable().optional(), status: z.string().optional() }).passthrough(),
      data => scaleupService.createProject(data), { licenseGuard: () => { const err = requireScaleupLicense(); if (err) throw Object.assign(new Error(err.errorMsg), { errorCode: err.errorCode }); } });
  });

  /** B1：新建/更新三级档案（写，需 scaleup.edit） */
  ipcMain.handle('scaleup:upsertLevel', (_event, params: unknown, token?: string) => {
    const licErr = requireScaleupLicense(); if (licErr) return licErr;
    const authErr = requireScaleupToken(token); if (authErr) return authErr;
    return executePolicy(_ctx, 'scaleup:upsertLevel', token, params,
      z.object({ project_id: z.number().int().positive(), level: z.string().trim().min(1), process_code: z.string().nullable().optional(), scale_basis: z.unknown().optional(), scale_basis_json: z.unknown().optional(), dataset_note: z.string().nullable().optional() }).passthrough(),
      data => scaleupService.upsertLevel(data), { licenseGuard: () => { const err = requireScaleupLicense(); if (err) throw Object.assign(new Error(err.errorMsg), { errorCode: err.errorCode }); } });
  });

  /** F7：仅无事实的 active 草稿物理删除；已有事实自动转归档。 */
  ipcMain.handle('scaleup:deleteProject', (_event, projectId: unknown, token?: string) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const authErr = requireScaleupToken(token);
    if (authErr) return authErr;
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid)) return ipcErr('INVALID_PARAM', 'projectId 不合法');
    try {
      const user = _ctx.currentUser();
      return ipcOk(scaleupService.deleteProject(pid, { userId: user.id, name: user.display_name || user.username, role: user.role }));
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });

  /** V5.5 W5：active → completed。完成前服务层逐条核验实测回录与风险评估齐套。 */
  ipcMain.handle('scaleup:completeProject', (_event, projectId: unknown, token?: string) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const authErr = requireScaleupToken(token);
    if (authErr) return authErr;
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid) || pid <= 0) return ipcErr('INVALID_PARAM', 'projectId 不合法');
    try {
      const user = _ctx.currentUser();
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
    const authErr = requireScaleupToken(token);
    if (authErr) return authErr;
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid) || pid <= 0) return ipcErr('INVALID_PARAM', 'projectId 不合法');
    try {
      const user = _ctx.currentUser();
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
    const policyResult = await executePolicy(_ctx, 'scaleup:run', token, params,
      z.object({ project_id: z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]), from_level: z.string().trim().min(1), to_level: z.string().trim().min(1), operating_point: z.record(z.unknown()).optional(), basis_task_id: z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]).nullable().optional() }),
      async () => true, { licenseGuard: () => { const err = requireScaleupLicense(); if (err) throw Object.assign(new Error(err.errorMsg), { errorCode: err.errorCode }); } });
    if (!policyResult.ok) return policyResult;
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const authErr = requireScaleupToken(token);
    if (authErr) return authErr;

    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as { project_id?: unknown; from_level?: string; to_level?: string; operating_point?: Record<string, unknown>; basis_task_id?: unknown };
    const projectId = parseInt(String(p.project_id), 10);
    if (!isFinite(projectId)) return ipcErr('INVALID_PARAM', 'project_id 不合法');
    const fromLevel = typeof p.from_level === 'string' ? p.from_level.trim() : '';
    const toLevel = typeof p.to_level === 'string' ? p.to_level.trim() : '';
    if (!fromLevel || !toLevel || fromLevel === toLevel) return ipcErr('INVALID_PARAM', 'from_level/to_level 不合法');

    // V5.3 T1：可选基准任务；未传维持"最近任务"现状。
    let basisTaskId: number | undefined;
    if (p.basis_task_id !== undefined && p.basis_task_id !== null && String(p.basis_task_id) !== '') {
      const parsed = parseInt(String(p.basis_task_id), 10);
      if (!isFinite(parsed)) return ipcErr('INVALID_PARAM', 'basis_task_id 不合法');
      basisTaskId = parsed;
    }

    const operatingPoint: Record<string, number> = {};
    if (p.operating_point && typeof p.operating_point === 'object') {
      for (const [fc, v] of Object.entries(p.operating_point)) {
        const num = parseFloat(String(v));
        if (fc && isFinite(num)) operatingPoint[fc] = num;
      }
    }

    try {
      const res = await scaleupService.runScaleup(projectId, fromLevel, toLevel, operatingPoint, basisTaskId);
      if (!res.ok) return ipcErr('SCALEUP_FAILED', res.error || '放大推演失败');
      return ipcOk(res);
    } catch (e) {
      return ipcErr('SCALEUP_FAILED', (e as Error).message);
    }
  });

  /** B2：推演记录回看（只读，免 token） */
  ipcMain.handle('scaleup:listRuns', (_event, projectId: unknown) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid)) return ipcErr('INVALID_PARAM', 'projectId 不合法');
    try {
      return ipcOk(scaleupService.listRuns(pid));
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** V5.4 D1：更新单条推演的人工族标签（写，需 scaleup.edit）。 */
  ipcMain.handle('scaleup:setFamilyTag', (_event, runId: unknown, tag: unknown, token?: string) => {
    const licErr = requireScaleupLicense(); if (licErr) return licErr;
    const authErr = requireScaleupToken(token); if (authErr) return authErr;
    const rid = parseInt(String(runId), 10);
    if (!isFinite(rid) || rid <= 0) return ipcErr('INVALID_PARAM', 'run_id 不合法');
    try { return ipcOk(scaleupService.setFamilyTag(rid, tag)); }
    catch (e) { return ipcErr('SET_FAMILY_TAG_FAILED', (e as Error).message); }
  });

  /** V5.4 D1：读取已有族标签，projectId 可选。 */
  ipcMain.handle('scaleup:listFamilyTags', (_event, projectId?: unknown) => {
    const licErr = requireScaleupLicense(); if (licErr) return licErr;
    try { return ipcOk(scaleupService.listFamilyTags(projectId)); }
    catch (e) { return ipcErr('LIST_FAMILY_TAGS_FAILED', (e as Error).message); }
  });

  /** V5.4 D1：只读族聚合，projectId 可选。 */
  ipcMain.handle('scaleup:familySummary', (_event, projectId?: unknown) => {
    const licErr = requireScaleupLicense(); if (licErr) return licErr;
    try { return ipcOk(scaleupService.getFamilySummary(projectId)); }
    catch (e) { return ipcErr('FAMILY_SUMMARY_FAILED', (e as Error).message); }
  });

  /**
   * V5.3 T4：组装单条放大可行性报告（含已国际化 HTML）。
   * 文件写出仍复用 report:exportPdf / report:exportDoc，避免重复建设导出栈。
   */
  ipcMain.handle('scaleup:exportFeasibilityReport', (_event, runId: unknown) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    try { _ctx.requireAuth(); } catch (e) { return ipcErr('AUTH_REQUIRED', (e as Error).message); }
    const rid = parseInt(String(runId), 10);
    if (!isFinite(rid)) return ipcErr('INVALID_PARAM', 'runId 不合法');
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
    const authErr = requireScaleupToken(token);
    if (authErr) return authErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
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
    const authErr = requireScaleupToken(token);
    if (authErr) return authErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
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
    const authErr = requireScaleupToken(token);
    if (authErr) return authErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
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
    let tid: number | undefined;
    if (taskId !== undefined && taskId !== null && String(taskId) !== '') {
      const parsed = parseInt(String(taskId), 10);
      if (!isFinite(parsed)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
      tid = parsed;
    }
    try {
      return ipcOk(scaleupService.getActualCandidates(rid, tid));
    } catch (e) {
      return ipcErr('ACTUAL_CANDIDATES_FAILED', (e as Error).message);
    }
  });

  /** B5：三级图谱拓扑差异对比（只读，免 token） */
  ipcMain.handle('scaleup:diffTopology', (_event, projectId: unknown, levelA: unknown, levelB: unknown) => {
    const licErr = requireScaleupLicense();
    if (licErr) return licErr;
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid)) return ipcErr('INVALID_PARAM', 'projectId 不合法');
    try {
      return ipcOk(scaleupService.diffTopology(pid, String(levelA || ''), String(levelB || '')));
    } catch (e) {
      return ipcErr('DIFF_FAILED', (e as Error).message);
    }
  });
}
