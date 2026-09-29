import { makeLogger } from '../logger';
const log = makeLogger('IPC/ML');
import { ipcMain, dialog } from 'electron';
import { z } from 'zod';
import path from 'path';
import fs from 'fs';
import { spawn, spawnSync } from 'child_process';
import { IpcContext } from '../ipc-context';
import { WINDOW_FEATURE_SCHEMA_VERSION, WINDOW_FEATURE_SCHEMA_CURRENT_HASH } from '../../shared/ml/window-feature-schema';
import { openGatedTrainingRun, finishTrainingRun, isTrainingAdmissionBlocked, assessableEntitiesForFeatureKeys, datasetValidationReceipt,
  mergeTrainingDataOrigins, importReceiptIdsForTask, registrableMetrics,
} from '../../services/formal-training-run-service';
import { sampleTimeForTask, effectiveValidationForSamples } from '../../services/ml-validation-policy';
import { mlBridgeService } from '../../services/ml-bridge-service';
import { taskRepository } from '../../repositories/task-repository';
import { cycleRepository } from '../../repositories/cycle-repository';
import { recommendationRepository } from '../../repositories/recommendation-repository';
import { processRepository } from '../../repositories/process-repository';
import { auditRepository } from '../../repositories/audit-repository';
import { settingsRepository } from '../../repositories/settings-repository';
import { capabilityManager, CapabilityError, CapabilityExpiredError } from '../ipc-capabilities';
import { licenseService } from '../../services/license-service';
import { ipcOk, ipcErr, IPC_ERROR_CODES } from '../ipc-result';
import { getDatabase } from '../database';
import { parseIpcInput } from '../ipc-policy';
import { getMlBundlePath, resolvePythonExe, startMlService, stopMlService, getMlRunMode, setMlBuildInProgress, resetMlRestartCount, setMlUserStopped, getMlStatus } from '../bootstrap';
import { taskContextBuilder } from '../../services/task-context-builder';
import { biasCorrectionService } from '../../services/bias-correction-service';
import { localKnowledgeRepository } from '../../repositories/local-knowledge-repository';
import { buildTrustScoreCalibrationReport } from '../../services/trust-score-calibration-service';
import {
  deriveDagEvidenceSummary,
  deriveTrainingSentinelReport,
} from '../../services/derived-metric-service';
import { reconciliationService } from '../../services/reconciliation-service';
import { mechanismCorrelationService } from '../../services/mechanism-correlation-service';
import { constraintCompilerService } from '../../services/constraint-compiler-service';
import { candidateAdmissionService } from '../../services/candidate-admission-service';
import { governanceService } from '../../services/governance-service';
import type { CandidateIndependentPrediction, DecisionCandidateEnvelope } from '../../shared/contracts/candidate-admission';
import {
  rebuildMlPoolFromSqlite,
  recordTrainingSnapshot,
} from '../../services/ml-lineage-invalidation-service';
import { buildMonotonicMap, getConfiguredMlValidation, registerMlTrainingHandlers } from './ml-training';
// E1/T1-3：覆盖 helper 已随 What-if 预测层下沉；这里直接依赖核心层，不再经由经济层。
import { applyNestedOverrides } from '../../services/whatif-predict-service';

type ExperimentPlanInput = {
  fields: Array<{ field_code: string; levels?: number; values?: number[] }>;
  maxRows?: number;
};

const candidateAdmissionIpcSchema = z.object({
  manifest_id: z.number().int().positive(),
  candidates: z.array(z.record(z.string(), z.unknown())).min(1).max(100),
}).strict();

function csvCell(v: unknown): string {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function linspace(lo: number, hi: number, n: number): number[] {
  if (n <= 1) return [lo];
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(Number((lo + (hi - lo) * i / (n - 1)).toFixed(6)));
  return out;
}

/** O2：只在主进程内把候选 MV 覆盖到现有任务上下文，供 predictEphemeral 独立复核。 */
function applyCandidateOverrides(value: unknown, overrides: Record<string, number>): unknown {
  if (Array.isArray(value)) return value.map(item => applyCandidateOverrides(item, overrides));
  if (!value || typeof value !== 'object') return value;
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(source)) out[key] = applyCandidateOverrides(item, overrides);
  const fieldCode = typeof source.field_code === 'string' ? source.field_code : '';
  const next = fieldCode ? overrides[fieldCode] : undefined;
  if (typeof next === 'number' && Number.isFinite(next)) {
    for (const key of ['actual_value', 'current_value', 'value_number', 'value']) {
      if (Object.prototype.hasOwnProperty.call(out, key) && typeof out[key] === 'number') out[key] = next;
    }
  }
  return out;
}

function parseIndependentPrediction(raw: Record<string, unknown>, envelope: DecisionCandidateEnvelope): CandidateIndependentPrediction | null {
  let parsed: Record<string, unknown> = {};
  try { parsed = JSON.parse(String(raw.prediction_json || '{}')) as Record<string, unknown>; } catch { return null; }
  const source = (parsed.predictions ?? parsed) as unknown;
  const rows: Record<string, unknown> = {};
  if (Array.isArray(source)) {
    for (const item of source) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const code = typeof row.field_code === 'string' ? row.field_code : typeof row.field_name === 'string' ? row.field_name : '';
      if (code) rows[code] = row;
    }
  } else if (source && typeof source === 'object') {
    for (const [code, item] of Object.entries(source as Record<string, unknown>)) rows[code] = item;
  }
  const predicted_outcomes: Record<string, { point: number; lower?: number; upper?: number; unit: string }> = {};
  for (const [code, expected] of Object.entries(envelope.predicted_outcomes)) {
    const row = rows[code];
    const obj = row && typeof row === 'object' ? row as Record<string, unknown> : {};
    const point = typeof obj.predicted_value === 'number' ? obj.predicted_value
      : typeof obj.value === 'number' ? obj.value
        : typeof obj.point === 'number' ? obj.point : null;
    if (point === null || !Number.isFinite(point)) continue;
    const item: { point: number; lower?: number; upper?: number; unit: string } = { point, unit: expected.unit };
    const lower = typeof obj.lower === 'number' ? obj.lower : typeof obj.q10 === 'number' ? obj.q10 : undefined;
    const upper = typeof obj.upper === 'number' ? obj.upper : typeof obj.q90 === 'number' ? obj.q90 : undefined;
    if (lower !== undefined && Number.isFinite(lower)) item.lower = lower;
    if (upper !== undefined && Number.isFinite(upper)) item.upper = upper;
    predicted_outcomes[code] = item;
  }
  const rawOod = String(raw.ood_status || 'unknown').toLowerCase();
  const ood: CandidateIndependentPrediction['ood'] = rawOod === 'in_dist'
    ? 'IN_DOMAIN' : rawOod === 'near_boundary' ? 'NEAR_BOUNDARY' : rawOod === 'out_of_dist' ? 'OUT_OF_DOMAIN' : 'UNKNOWN';
  const interval_available = Object.keys(envelope.predicted_outcomes).length > 0
    && Object.keys(envelope.predicted_outcomes).every(code => predicted_outcomes[code]?.lower !== undefined && predicted_outcomes[code]?.upper !== undefined);
  return { predicted_outcomes, ood, interval_available, interval_reason: interval_available ? null : 'ML_OUTPUT_INTERVAL_MISSING', cvar_status: 'UNAVAILABLE' };
}

export function buildExperimentPlanCsvForTest(
  input: ExperimentPlanInput,
  fieldRows?: Record<string, { field_name?: string | null; safe_range_min?: number | null; safe_range_max?: number | null; unit?: string | null }>
): { csv: string; rowCount: number; mode: 'full_factorial' | 'lhs'; fields: string[] } {
  const fields = Array.isArray(input?.fields) ? input.fields.slice(0, 4) : [];
  if (fields.length < 2 || fields.length > 4) throw new Error('请选择 2-4 个参数字段');
  const maxRows = Math.min(Math.max(parseInt(String(input.maxRows ?? 100), 10) || 100, 4), 500);
  const axes = fields.map((f) => {
    const code = String(f.field_code || '').trim();
    if (!code) throw new Error('field_code 不能为空');
    let values = Array.isArray(f.values) ? f.values.map(Number).filter((v) => Number.isFinite(v)) : [];
    if (values.length === 0) {
      const meta = fieldRows?.[code];
      const lo = Number(meta?.safe_range_min);
      const hi = Number(meta?.safe_range_max);
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) throw new Error(`字段 ${code} 缺少有效 safe_range`);
      const levels = Math.min(Math.max(parseInt(String(f.levels ?? 3), 10) || 3, 2), 5);
      values = linspace(lo, hi, levels);
    }
    values = Array.from(new Set(values.map((v) => Number(v.toFixed(6)))));
    if (values.length < 2) throw new Error(`字段 ${code} 至少需要 2 个水平`);
    return { code, values };
  });

  const productSize = axes.reduce((n, a) => n * a.values.length, 1);
  const rows: Array<Record<string, number>> = [];
  if (productSize <= maxRows) {
    const walk = (idx: number, cur: Record<string, number>) => {
      if (idx >= axes.length) { rows.push({ ...cur }); return; }
      const axis = axes[idx];
      for (const v of axis.values) {
        cur[axis.code] = v;
        walk(idx + 1, cur);
      }
    };
    walk(0, {});
  } else {
    for (let i = 0; i < maxRows; i++) {
      const row: Record<string, number> = {};
      axes.forEach((axis, j) => {
        row[axis.code] = axis.values[(i + j) % axis.values.length];
      });
      rows.push(row);
    }
  }

  const headers = ['run_no', ...axes.map((a) => a.code), 'status', 'note'];
  const lines = [headers.map(csvCell).join(',')];
  rows.forEach((row, i) => {
    lines.push([i + 1, ...axes.map((a) => row[a.code]), 'planned', ''].map(csvCell).join(','));
  });
  return { csv: lines.join('\n'), rowCount: rows.length, mode: productSize <= maxRows ? 'full_factorial' : 'lhs', fields: axes.map((a) => a.code) };
}

function readDiscoveredFormulaRegistry(): unknown[] {
  const raw = settingsRepository.get('ml_discovered_formula_registry');
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendDiscoveredFormulaRegistry(entry: Record<string, unknown>): Record<string, unknown> {
  const rows = readDiscoveredFormulaRegistry();
  const saved = { ...entry, id: `formula_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, saved_at: new Date().toISOString() };
  rows.unshift(saved);
  settingsRepository.set('ml_discovered_formula_registry', JSON.stringify(rows.slice(0, 200)));
  return saved;
}

/**
 * #25②/#23：把「无预测目标/请先训练模型」这类假阴性升级为精准诊断——回报该任务实际路由的工艺，
 * 并区分「该工艺模型尚未训练」与「已训练但本任务未包含其目标字段」两种根因，避免误导用户去重复训练。
 * 与增益矩阵 ipc/ml.ts 内的诊断口径一致（getTrainStatus 取该工艺 model_loaded/targets）。
 * 返回一段可直接展示的中文错误串（与其它 whatif 错误同例由前端 escapeHtml 直显，不走 t()）。
 */
async function diagnoseEmptyTargets(taskId: number): Promise<string> {
  const db = getDatabase();
  const taskProcessRow = db.prepare('SELECT process_code FROM analysis_tasks WHERE id = ?').get(taskId) as { process_code?: string | null } | undefined;
  const procCode = (taskProcessRow && taskProcessRow.process_code) || undefined;
  const procLabel = procCode || 'needle_coke（默认）';
  try {
    const st = await mlBridgeService.getTrainStatus(procCode);
    if (!st.model_loaded || (st.targets || []).length === 0) {
      return `工艺「${procLabel}」的模型尚未训练（或未配置目标字段），无法做敏感性分析。请到 ML 监控页 → 服务状态，对该工艺训练模型后再试。`;
    }
    // 模型已训练且有目标，但本任务上下文未命中任何目标 → 目标字段未导入到本任务
    return `工艺「${procLabel}」的模型已训练，但本任务未包含其目标字段（模型目标：${(st.targets || []).join('、')}），故无可预测目标。请从工艺图谱为本任务导入对应「产品口 (sink)」节点后再试。`;
  } catch {
    return `无法获取工艺「${procLabel}」的模型状态（ML 服务可能未就绪）。请确认 ML 服务在线且该工艺模型已训练后再试。`;
  }
}

/**
 * P6-2：从 field_dictionary.monotonic_json 装配单调约束映射，供 Python 训练侧
 * 按 feature_cols 顺序构造 monotone_constraints 元组。
 * 返回 {feature_code: {target_field_code: 1|-1}}——仅保留本次训练实际存在的目标列、
 * 仅接受 ±1 方向（0/缺失/非法一律忽略）。读取失败退化为空（无约束），绝不阻断训练。
 */
/**
 * Z1 D1 装机实测（第五堵墙）：从已完成任务训练的收据须按注册闸要的 status / version 两层摆指标，
 * 并带回侧车的工件清单。V6.7 J36 只给数据接入两条入池路径做了（historian-import-service），
 * 本入口漏了 ⇒ 注册闸恒报「训练收据缺少可验证的目标指标」。与 J36 同一实现（registrableMetrics），
 * 证据不齐时照旧保持平铺、由注册闸如实报缺。放在注册函数外，不增加 registerMlHandlers 的圈复杂度。
 */
async function taskTrainingReceiptMetrics(
  trained: boolean, trainingRunId: string, processCode: string, targetMetrics: Record<string, unknown>, sampleCount: number,
): Promise<{ metrics: Record<string, unknown>; artifactPaths: Record<string, unknown> | undefined }> {
  const version = trained ? await mlBridgeService.trainingVersionFor(trainingRunId, processCode).catch(() => null) : null;
  const shaped = registrableMetrics({ targetMetrics, version, trainingRunId, sampleCount });
  return { metrics: shaped.metrics, artifactPaths: shaped.artifactPaths ?? undefined };
}

export function registerMlHandlers(ctx: IpcContext): void {
  // G3：训练域独立注册；外部仍只调用 registerMlHandlers，IPC 通道名保持不变。
  registerMlTrainingHandlers(ctx);

  ipcMain.handle('ml:predict', async (_event, taskId: number, contextJson: any) => {
    // S2-B：在读取 renderer context 或触发 ML HTTP/预测落库前校验任务执行权。
    ctx.assertEntityAccess('task', taskId, 'execute');
    // ⚠ 原始数据规范（方案①）：
    //   contextJson 必须是【原始】TaskContextPackage（taskContextBuilder.build() 输出），
    //   不得传入 desensitizedPackage——任务级随机仿射盐使脱敏值跨任务不可比，
    //   ML 在脱敏空间无法有效学习和预测。
    // ⚠ 此 handler 目前仅供主进程内部服务层使用（external-model-call-service.ts 直接调
    //   mlBridgeService.predict，不走 IPC）。若将来渲染层需要预测结果，应通过
    //   task:getMLPrediction 等专用 handler 读取已存结果，而非直接调用本 handler。
    ctx.requireAuth(); // 防止未认证进程绕过业务层直接触发 ML 调用
    return mlBridgeService.predict({ task_id: taskId, context_json: contextJson });
  });

  // 审查 P3-01：ml:findSimilarTasks（→ Python /similar hash 假数据）已删除，渲染层无调用；
  //   相似案例统一走下方真实 CBR ml:findSimilarArchived。

  // P2-T4 CBR：从归档任务检索最相似案例（纯 TS 欧氏距离，缓存 5 分钟）
  ipcMain.handle('ml:findSimilarArchived', (_event, taskId: number, topN?: number) => {
    // 先保护源任务，拒绝路径不得触发归档检索或缓存装载。
    ctx.assertEntityAccess('task', taskId, 'read');
    const parsedTopN = parseInt(String(topN ?? 3), 10);
    const requestedTopN = Number.isFinite(parsedTopN) ? Math.min(Math.max(parsedTopN, 1), 50) : 3;
    const actor = ctx.currentUser();
    if (actor.role === 'admin') {
      return ipcOk(taskRepository.findSimilarArchivedTasks(taskId, requestedTopN).slice(0, requestedTopN));
    }
    // 当前 CBR 返回任务名/code/目标摘要和内部 ID，不属于可安全共享投影；operator
    // 必须先取完整候选再按 owner 过滤、最后截 requestedTopN；若先按全库 topN 截断，
    // 排名靠前的他人任务会把本人候选挤出结果。Repository 本身已装载全候选后再 slice，
    // 因此这里用 MAX_SAFE_INTEGER 不增加其 DB 扫描范围，只避免过早截断返回数组。
    const rows = taskRepository.findSimilarArchivedTasks(taskId, Number.MAX_SAFE_INTEGER);
    const db = getDatabase();
    const ownsTask = db.prepare('SELECT 1 FROM analysis_tasks WHERE id = ? AND creator_user_id = ?');
    return ipcOk(rows.filter((row) => Boolean(ownsTask.get(row.task_id, actor.id))).slice(0, requestedTopN));
  });

  // 贝叶斯 DAG 因果推断：查询结构化驳回样本数，返回解锁状态
  ipcMain.handle('ml:dagStatus', () => {
    const db = getDatabase();
    const evidence = deriveDagEvidenceSummary(db);
    const currentCount = evidence.effective_event_count;
    const requiredCount = 200;
    return ipcOk({
      currentCount,
      requiredCount,
      unlocked: currentCount >= requiredCount,
      production_ready: currentCount >= requiredCount
        && evidence.independent_batch_count >= 2
        && evidence.variable_count >= 2,
      progressPct: Math.min(100, Math.round((currentCount / requiredCount) * 100)),
      evidence,
      blockers: [
        ...(currentCount < requiredCount ? [`STRUCTURED_EVENT_COUNT:${currentCount}/${requiredCount}`] : []),
        ...(evidence.independent_batch_count < 2
          ? [`INDEPENDENT_BATCH_COUNT:${evidence.independent_batch_count}/2`] : []),
        ...(evidence.variable_count < 2 ? [`VARIABLE_COVERAGE:${evidence.variable_count}/2`] : []),
      ],
    });
  });

  // 贝叶斯 DAG 因果推断：数据聚合 + 调用 ML 服务运行 PC 算法
  ipcMain.handle('ml:dagAnalysis', async (_event) => {
    // LIC-1：causal.dag 许可证门禁
    try { licenseService.requireFeature('causal.dag'); } catch (e) {
      return ipcErr('FEATURE_NOT_LICENSED', (e as Error).message);
    }
    // DR-4：令牌桶限流（PC 算法计算量大，防止并发滥用）
    if (!ctx.sensitiveIpcLimiter.tryRemoveTokens(1)) {
      auditRepository.writeAuditLog({ action_code: 'IPC_RATE_LIMIT_HIT', action_target_type: 'system', action_target_id: 0, operator_name: '未知', detail_json: JSON.stringify({ op: 'ml:dagAnalysis' }) });
      return ipcErr('IPC_RATE_LIMIT_EXCEEDED', '调用过于频繁，请稍后再试（每分钟最多 30 次）');
    }
    const db = getDatabase();
    // 门控检查
    const dagEvidence = deriveDagEvidenceSummary(db);
    const currentCount = dagEvidence.effective_event_count;
    if (currentCount < 200) {
      return ipcErr('INSUFFICIENT_DATA', `需要 200 条结构化驳回样本，当前 ${currentCount} 条`);
    }
    // 从归档任务收集特征数据
    const featureRows = db.prepare(`
      SELECT
        t.id as task_id,
        t.production_batch_id,
        mpv.field_code,
        CAST(mpv.actual_value AS REAL) as actual_value
      FROM analysis_tasks t
      JOIN task_process_metric_values mpv ON mpv.task_id = t.id
      WHERE t.task_status = 'archived'
        AND (t.is_archived IS NULL OR t.is_archived = 0)
        AND mpv.actual_value IS NOT NULL
      ORDER BY COALESCE(t.updated_at, t.created_at), t.id
    `).all() as Array<{
      task_id: number;
      production_batch_id: string | null;
      field_code: string;
      actual_value: number;
    }>;

    if (!featureRows.length) {
      return ipcErr('INSUFFICIENT_DATA', '没有足够的归档任务特征数据');
    }
    // 有真实生产批次时按批次去重；历史未绑定任务保留 task 粒度作为技术运行兼容，
    // 但不会贡献 production_ready 的独立批次数。
    const taskMap = new Map<string, Record<string, number>>();
    for (const r of featureRows) {
      const evidenceKey = r.production_batch_id
        ? `batch:${r.production_batch_id}`
        : `legacy-task:${r.task_id}`;
      if (!taskMap.has(evidenceKey)) taskMap.set(evidenceKey, {});
      taskMap.get(evidenceKey)![r.field_code] = r.actual_value;
    }
    // 找出出现次数 >= 50% 且最多 30 列的特征（保证 PC 算法效率）
    const colCounts = new Map<string, number>();
    for (const vals of taskMap.values()) {
      for (const col of Object.keys(vals)) {
        colCounts.set(col, (colCounts.get(col) ?? 0) + 1);
      }
    }
    const minOcc = Math.max(3, Math.floor(taskMap.size * 0.5));
    const colNames = [...colCounts.entries()]
      .filter(([, cnt]) => cnt >= minOcc)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 30)
      .map(([col]) => col);

    if (colNames.length < 2) {
      return ipcErr('INSUFFICIENT_DATA', '没有足够的公共特征列（至少需要 2 列）');
    }
    // 计算各列中位数（用于缺失填充）
    const colMedians: Record<string, number> = {};
    for (const col of colNames) {
      const vals = [...taskMap.values()]
        .map(v => v[col])
        .filter(v => v !== undefined)
        .sort((a, b) => a - b);
      colMedians[col] = vals[Math.floor(vals.length / 2)] ?? 0;
    }
    // 构建数据矩阵
    const dataRows: number[][] = [];
    for (const taskVals of taskMap.values()) {
      dataRows.push(colNames.map(col => taskVals[col] ?? colMedians[col]));
    }
    // 调用 ML 服务
    try {
      const result = await mlBridgeService.dagAnalysis({ col_names: colNames, data: dataRows });
      // 缓存因果边（field_code 级），供 causal_topology 融合（联动开关开启时读取）
      if (result && result.ok && Array.isArray(result.edges)) {
        try {
          settingsRepository.set('dag_cached_topology', JSON.stringify({
            edges: result.edges,
            n_samples: result.n_samples ?? null,
            algorithm: result.algorithm ?? null,
            cached_at: new Date().toISOString(),
          }));
        } catch { /* 缓存写入失败不影响返回结果 */ }
      }
      return ipcOk(result);
    } catch (e) {
      return ipcErr('ML_SERVICE_ERROR', (e as Error).message);
    }
  });

  ipcMain.handle('ml:getPrediction', (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'read');
    return processRepository.getMLPrediction(taskId);
  });

  /** 读取 causal_edges 表所有 BBN 驳回驱动边（供 DAG 可视化叠加显示） */
  ipcMain.handle('ml:getCausalEdges', (_event) => {
    try {
      const db = getDatabase();
      const rows = db.prepare(
        `SELECT parent, child, p_value, sample_count, edge_type
         FROM causal_edges
         ORDER BY p_value DESC, sample_count DESC`
      ).all() as Array<{ parent: string; child: string; p_value: number; sample_count: number; edge_type: string }>;
      return ipcOk(rows);
    } catch (e) {
      return ipcErr('CAUSAL_EDGES_QUERY_FAILED', (e as Error).message);
    }
  });

  // DR-8：BBN 条件概率增量更新
  // 调用 Python 计算新的 Laplace 平滑值，然后写入本地 causal_edges 表
  ipcMain.handle('ml:updateBbn', async (_event, parent: string, child: string, rejectionType: string, fieldCode?: string) => {
    if (!parent || typeof parent !== 'string') return ipcErr('INVALID_PARAM', 'parent 不能为空');
    if (!child  || typeof child  !== 'string') return ipcErr('INVALID_PARAM', 'child 不能为空');

    const db = getDatabase();
    // 读取当前 causal_edges 记录（首次为 null，使用先验 0.5 / count=0）
    const existing = db.prepare(
      'SELECT p_value, sample_count FROM causal_edges WHERE parent = ? AND child = ?'
    ).get(parent, child) as { p_value: number; sample_count: number } | undefined;

    const currentP   = existing?.p_value     ?? 0.5;
    const currentCnt = existing?.sample_count ?? 0;

    try {
      const mlResult = await mlBridgeService.updateBbn(parent, child, rejectionType, currentP, currentCnt);
      if (!mlResult.ok) {
        return ipcErr('ML_SERVICE_ERROR', mlResult.error ?? 'BBN 更新失败');
      }

      const newP   = mlResult.new_p_value     ?? currentP;
      const newCnt = mlResult.new_sample_count ?? currentCnt + 1;

      // 写入 / 更新 causal_edges（upsert 语义）
      db.prepare(`
        INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type, field_code, updated_at)
        VALUES (?, ?, ?, ?, 'inferred', ?, datetime('now'))
        ON CONFLICT(parent, child) DO UPDATE SET
          p_value      = excluded.p_value,
          sample_count = excluded.sample_count,
          field_code   = COALESCE(excluded.field_code, causal_edges.field_code),
          updated_at   = excluded.updated_at
      `).run(parent, child, newP, newCnt, typeof fieldCode === 'string' && fieldCode.trim() ? fieldCode.trim() : null);

      return ipcOk({
        parent,
        child,
        field_code: typeof fieldCode === 'string' && fieldCode.trim() ? fieldCode.trim() : null,
        new_p_value: newP,
        new_sample_count: newCnt,
        delta_p: mlResult.delta_p ?? 0,
      });
    } catch (e) {
      return ipcErr('ML_SERVICE_ERROR', (e as Error).message);
    }
  });

  // P6-10: 训练数据哨兵 — 只读扫描，无需鉴权，供前端在弹窗前预检
  ipcMain.handle('ml:trainSentinelCheck', async (_event) => {
    try {
      const db = getDatabase();
      return ipcOk(deriveTrainingSentinelReport(db));
    } catch (e) {
      return ipcErr('SENTINEL_ERROR', (e as Error).message);
    }
  });

  // V6.1 M6：`purpose` 显式区分正式训练与研发/实验训练。缺省 FORMAL——
  // 默认走研发会让准入门形同虚设，宁可让不合格数据被挡下并给出人语原因。
  ipcMain.handle('ml:trainFromArchived', async (event, capabilityToken?: string, excludeTaskIds?: unknown, purpose?: unknown) => {
    const trainingPurpose: 'FORMAL' | 'RESEARCH' = purpose === 'RESEARCH' ? 'RESEARCH' : 'FORMAL';
    // DR-10：IPC 窗口 ID 来源校验
    if (ctx.mainWindowId !== null && event.sender.id !== ctx.mainWindowId) {
      auditRepository.writeAuditLog({ action_code: 'IPC_UNAUTHORIZED_SENDER', action_target_type: 'system', action_target_id: 0, operator_name: '未知', detail_json: JSON.stringify({ op: 'ml:trainFromArchived', senderId: event.sender.id, mainWindowId: ctx.mainWindowId }) });
      return { ok: false, errorCode: 'IPC_UNAUTHORIZED_SENDER', error: '非法渲染进程来源，请求已拒绝' };
    }
    // P3-T1: 许可证功能守卫
    try { licenseService.requireFeature('ml.train'); } catch (e) {
      return { ok: false, errorCode: 'FEATURE_NOT_LICENSED', error: (e as Error).message };
    }
    // T4 Capability 强制验证
    try { capabilityManager.consume(capabilityToken || '', 'ml:trainFromArchived'); } catch (e) {
      const err = e as CapabilityError | CapabilityExpiredError;
      auditRepository.writeAuditLog({ action_code: 'capability_rejected', action_target_type: 'system', action_target_id: 0, operator_name: '未知', detail_json: JSON.stringify({ op: 'ml:trainFromArchived', reason: err.message }) });
      return { ok: false, errorCode: err.errorCode || IPC_ERROR_CODES.CAPABILITY_REQUIRED, error: err.message };
    }
    // DR-4：令牌桶限流
    if (!ctx.sensitiveIpcLimiter.tryRemoveTokens(1)) {
      auditRepository.writeAuditLog({ action_code: 'IPC_RATE_LIMIT_HIT', action_target_type: 'system', action_target_id: 0, operator_name: '未知', detail_json: JSON.stringify({ op: 'ml:trainFromArchived' }) });
      return { ok: false, errorCode: 'IPC_RATE_LIMIT_EXCEEDED', error: '调用过于频繁，请稍后再试（每分钟最多 30 次）' };
    }
    // #18/#25 P4b：每条样本随附其工艺归属 + 自身特征/标签列，供按工艺分组各自派生 schema。
    // sample 本身保持洁净（仅 features+labels+_meta），工艺路由经 setSchema/train 的 process_code 透传。
    const DEFAULT_PC = 'needle_coke';
    type BuiltSample = { sample: Record<string, unknown>; pc: string; featKeys: string[]; labelKeys: string[] };
    const built: BuiltSample[] = [];
    let balanceDowngradedCount = 0;

    // 方案 A 解耦：归档路径与"活跃已完成任务"路径共用同一样本装配器，
    // 保证 features/labels/dq/周期相位/权重 特征契约逐字一致（杜绝两路径漂移）。
    const buildSampleFromContext = (
      fc: { features?: unknown; labels?: unknown; dq_flag_count?: unknown },
      taskId: number,
      taskType: string,
      processCode: string | null | undefined,
    ): BuiltSample | null => {
      const features = (fc.features && typeof fc.features === 'object') ? fc.features as Record<string, number> : {};
      const labels = (fc.labels && typeof fc.labels === 'object') ? fc.labels as Record<string, number> : {};
      // 必须同时有特征与标签才是有效训练样本
      if (Object.keys(features).length === 0 || Object.keys(labels).length === 0) return null;
      // P2-T9: 读取该任务的样本权重（由 completeReview 写入 execution_feedbacks；未复盘默认 1.0）
      let sampleWeight = 1.0;
      let sampleClass: 'A' | 'B' | 'C' | null = null;
      try {
        const feedbacks = recommendationRepository.getExecutionFeedbacksByTask(taskId);
        const fb = feedbacks.length > 0 ? (feedbacks[0] as unknown as Record<string, unknown>) : null;
        if (fb && typeof fb['sample_weight'] === 'number') sampleWeight = fb['sample_weight'] as number;
        if (fb && (fb['sample_class'] === 'A' || fb['sample_class'] === 'B' || fb['sample_class'] === 'C')) sampleClass = fb['sample_class'];
      } catch { /* 权重读取失败退化为 1.0 */ }
      // V6.0 I2：A 类反馈还必须通过其绑定批次的所有启用装置平衡配置。
      // 不改写专家反馈事实，而是在训练池入口将不合格 A 样本降为 B 权重，确保其绝不以 A 级入池。
      if (sampleClass === 'A') {
        const task = taskRepository.getTaskById(taskId);
        const balance = reconciliationService.assessBatchTrainingEligibility(processCode, task?.production_batch_id);
        if (!balance.eligible_for_a) {
          sampleClass = 'B';
          sampleWeight = 0.5;
          balanceDowngradedCount++;
        }
      }
      const task = taskRepository.getTaskById(taskId);
      let taskWindow: { id: string; window_start: string; window_end: string } | undefined;
      let taskLineageIds: string[] = [];
      let taskImportReceiptIds: number[] = [];
      if (task?.production_batch_id) {
        const db = getDatabase();
        taskWindow = db.prepare(`SELECT id,window_start,window_end FROM batch_process_windows
          WHERE batch_id=? AND process_code=? ORDER BY confidence DESC,window_end DESC,id DESC LIMIT 1`)
          .get(task.production_batch_id, processCode ?? task.process_code) as { id: string; window_start: string; window_end: string } | undefined;
        const lineageRows = db.prepare(`SELECT DISTINCT u.lineage_id,l.import_batch_id
          FROM data_usage_links u
          LEFT JOIN data_lineage_records l ON l.id=u.lineage_id
          WHERE u.consumer_type='task' AND u.consumer_id=? AND u.purpose='production_batch_task_context'
          ORDER BY u.lineage_id`).all(String(taskId)) as Array<{ lineage_id: string; import_batch_id: number | null }>;
        taskLineageIds = lineageRows.map(row => row.lineage_id);
        taskImportReceiptIds = Array.from(new Set(lineageRows
          .map(row => row.import_batch_id)
          .filter((id): id is number => Number.isSafeInteger(id) && Number(id) > 0)));
      }
      // Z1 D1：文件导入建 / 挂的任务不绑生产批次，回执关联记在导入交接表——并入，否则准入等级恒「未评估」
      taskImportReceiptIds = importReceiptIdsForTask(getDatabase(), taskId, taskImportReceiptIds);
      // Z1 D1 第六堵墙：不绑生产批次的任务（文件导入）也要有样本时间，供时间滚动留出验证
      const sampleTime = sampleTimeForTask(getDatabase(), taskId, taskWindow);
      // M2：身份元数据只作血缘、去重和 group_batch 切分；所有字段以下划线
      // 开头，且不进入 featKeys/labelKeys，绝不可成为模型特征。
      const sample: Record<string, unknown> = {
        ...features,
        ...labels,
        _task_id: taskId,
        _task_type: taskType,
        _production_batch_id: task?.production_batch_id ?? null,
        _process_code: processCode ?? null,
        _source_kind: 'task_context',
        _source_lineage_ids: taskLineageIds,
        _source_import_receipt_ids: taskImportReceiptIds,
        _steady_state_window_id: taskWindow?.id ?? null,
        _sampled_at: sampleTime.end,
        _sampled_at_source: sampleTime.source,
        _window_start: sampleTime.start,
        _window_end: sampleTime.end,
        _quality_grade: task?.data_quality_grade ?? null,
        // J86：归档训练沿用任务实体的来源；旧任务无标记时才如实保留 LEGACY_EXISTING。
        _data_origin: task?.data_origin ?? 'LEGACY_EXISTING',
        _label_verification_status: sampleClass === 'A' ? 'VERIFIED' : 'UNVERIFIED',
        _sample_weight: sampleWeight,
        _sample_class: sampleClass,
      };
      const featKeys = [...Object.keys(features)];
      const labelKeys = [...Object.keys(labels)];
      // Item 2：数据质量标记计数作为特征（与运行时 _extract_features_from_context 对齐）
      if (typeof fc.dq_flag_count === 'number') {
        sample.dq_flag_count = fc.dq_flag_count;
        featKeys.push('dq_flag_count');
      }
      // P0-A3：工况相位特征（与预测侧 task-context-builder→_extract_feature_row 严格同列名）。
      // 由任务的 cycle_id/cycle_phase_hours 经 getCycleContext 派生（单一事实来源）。
      try {
        const liveTask = taskRepository.getTaskById(taskId);
        if (liveTask && (liveTask.cycle_id != null || liveTask.cycle_phase_hours != null)) {
          const cc = cycleRepository.getCycleContext(liveTask.cycle_id, liveTask.cycle_phase_hours);
          if (typeof cc.cycle_phase_hours === 'number') { sample.cycle_phase_hours = cc.cycle_phase_hours; featKeys.push('cycle_phase_hours'); }
          if (typeof cc.run_length_days === 'number')  { sample.run_length_days  = cc.run_length_days;  featKeys.push('run_length_days'); }
        }
      } catch { /* 周期特征派生失败退化为无该特征，不阻断训练 */ }
      // #18/#25 P4b：工艺归属（NULL → needle_coke 兼容存量）
      const pc = (typeof processCode === 'string' && processCode) ? processCode : DEFAULT_PC;
      return { sample, pc, featKeys, labelKeys };
    };

    // 数据源①：已归档任务——使用归档时持久化的【原始】扁平特征 context（旧版归档无此字段则跳过）。
    const archivedResult = taskRepository.listArchivedTasks({ limit: 500, offset: 0 });
    for (const archivedTask of archivedResult.tasks) {
      try {
        const snapshot = archivedTask.snapshot_json ? JSON.parse(archivedTask.snapshot_json as string) : null;
        if (!snapshot || !snapshot.feature_context || typeof snapshot.feature_context !== 'object') continue;
        const b = buildSampleFromContext(
          snapshot.feature_context,
          archivedTask.original_task_id as number,
          archivedTask.task_type as string,
          archivedTask.process_code as string | null,
        );
        if (b) built.push(b);
      } catch {
        // 忽略解析失败的归档任务
      }
    }

    // 数据源②（方案 A 解耦）：未归档但已"反馈完成/复盘完成"的活跃任务——现场即时构建特征。
    // 使 ML 飞轮不再依赖人工归档：专家完成反馈后任务即进入训练集，归档回归"回收站/结案"语义。
    // 已归档任务（is_archived=1）天然被 listTrainableLiveTasks 排除，与数据源①不重叠。
    for (const lt of taskRepository.listTrainableLiveTasks()) {
      try {
        const fc = taskRepository.buildFeatureContextForTask(lt.id);
        if (!fc) continue;
        const b = buildSampleFromContext(fc, lt.id, lt.task_type, lt.process_code);
        if (b) built.push(b);
      } catch {
        // 忽略单任务构建失败，不阻断整体训练
      }
    }
    // P6-10: 应用用户手动排除列表（哨兵弹窗勾选排除的批次）
    const excludeSet = new Set<number>(
      Array.isArray(excludeTaskIds)
        ? (excludeTaskIds as unknown[]).filter(id => typeof id === 'number' && Number.isInteger(id)) as number[]
        : []
    );
    const builtAfterExclusion = excludeSet.size > 0
      ? built.filter(b => !excludeSet.has(b.sample._task_id as number))
      : built;
    const manualExcludeCount = built.length - builtAfterExclusion.length;

    // P6-10: 近重复检测 — 特征行四舍五入(4位)后生成字符串键，重复行只保留一条
    const seenKeys = new Set<string>();
    let dedupeCount = 0;
    const dedupedBuilt: BuiltSample[] = [];
    for (const b of builtAfterExclusion) {
      const s = b.sample;
      const key = Object.keys(s)
        .filter(k => !k.startsWith('_'))   // 排除 _task_id/_task_type/_sample_weight 等元字段
        .sort()
        .map(k => {
          const v = s[k];
          return `${k}:${typeof v === 'number' ? Math.round(v * 10000) / 10000 : String(v)}`;
        })
        .join('|');
      if (seenKeys.has(key)) {
        dedupeCount++;
      } else {
        seenKeys.add(key);
        dedupedBuilt.push(b);
      }
    }
    // 同一生产批次的重复任务不得增加该物理批次的训练权重；保留反馈权重较高的一条。
    const byProductionBatch = new Map<string, BuiltSample>();
    const batchDedupedBuilt: BuiltSample[] = [];
    let batchDedupeCount = 0;
    for (const b of dedupedBuilt) {
      const batchId = typeof b.sample._production_batch_id === 'string' ? b.sample._production_batch_id.trim() : '';
      if (!batchId) { batchDedupedBuilt.push(b); continue; }
      const prior = byProductionBatch.get(batchId);
      if (!prior) { byProductionBatch.set(batchId, b); batchDedupedBuilt.push(b); continue; }
      batchDedupeCount++;
      const priorWeight = Number(prior.sample._sample_weight) || 0;
      const weight = Number(b.sample._sample_weight) || 0;
      if (weight > priorWeight) {
        const index = batchDedupedBuilt.indexOf(prior);
        if (index >= 0) batchDedupedBuilt[index] = b;
        byProductionBatch.set(batchId, b);
      }
    }
    if (manualExcludeCount > 0 || dedupeCount > 0 || batchDedupeCount > 0) {
      log.info(`[P6-10] 哨兵: 手动排除 ${manualExcludeCount} 条，近重复去重 ${dedupeCount} 条，同生产批次去重 ${batchDedupeCount} 条，剩余 ${batchDedupedBuilt.length} 条用于训练`);
    }
    if (balanceDowngradedCount > 0) log.warn(`[I2] ${balanceDowngradedCount} 条 A 类样本因装置平衡未达要求降为 B 类训练权重`);

    if (batchDedupedBuilt.length === 0) {
      return { ok: false, error: '未找到含特征的训练数据。请确认已有"反馈完成/复盘完成/已归档"的任务且包含工艺参数与产品质量数据' };
    }

    // #18/#25 P4b：按工艺分组——FCC 样本只进 FCC 池、各组各自派生 schema 训练，互不混池。
    const groups = new Map<string, BuiltSample[]>();
    for (const b of batchDedupedBuilt) {
      const g = groups.get(b.pc);
      if (g) g.push(b); else groups.set(b.pc, [b]);
    }

    let anyStarted = false;
    let lastError = '';
    const perProcess: Array<{
      process_code: string;
      sample_count: number;
      ok: boolean;
      snapshot_id?: string;
      /** V6.1 M6：本次训练收据 ID（贯穿 ML 调用、审计与模型注册）。 */
      training_run_id?: string;
      purpose?: string;
      admission_grade?: string;
      error?: string;
    }> = [];
    const actor = ctx.actor();
    for (const [pc, groupBuilt] of groups) {
      const featureColSet = new Set<string>();
      const labelColSet = new Set<string>();
      for (const b of groupBuilt) {
        b.featKeys.forEach(k => featureColSet.add(k));
        b.labelKeys.forEach(k => labelColSet.add(k));
      }
      const groupSamples = groupBuilt.map(b => b.sample);
      // Z1 D1 第六堵墙（负责人裁定）：按批次留出遇到无批次样本时本次改用时间滚动留出，原因进收据
      const validation = effectiveValidationForSamples(getConfiguredMlValidation(pc), groupSamples);
      // 方案①：动态设定本工艺 schema（特征=工艺+原料+数据质量；标签=产品质量），再训练。
      // P6-2：携带单调约束（按本组 feature/label 列从 field_dictionary 装配）。
      try {
        const featureColsArr = [...featureColSet];
        const labelColsArr = [...labelColSet];
        await mlBridgeService.setSchema(
          featureColsArr, labelColsArr, buildMonotonicMap(featureColsArr, labelColsArr),
          undefined, undefined, undefined, pc, validation,
          // V6.1 M9：训练侧声明本次特征契约（winfeat.v1）。Python 把它写进模型工件，
          // 预测运行时按它判定"模型要求的特征与 payload 契约是否一致"（缺失显式降级）。
          { version: WINDOW_FEATURE_SCHEMA_VERSION, hash: WINDOW_FEATURE_SCHEMA_CURRENT_HASH }
        );
      } catch (e) {
        log.warn(`[ml:trainFromArchived] 工艺 ${pc} setSchema 失败，将回退默认 schema: ${e}`);
      }
      // V6.1 M6：正式训练闸门——冻结数据集 candidate → 质量准入 → 原子消费 → 收据。
      // 这条入口此前直接调 ML：不冻结、不过准入、不写 model_training_runs，
      // 于是 model-registry-service 拿来发资格的"训练证据"在新数据上根本不存在。
      let gate: { candidate: { candidateId: number }; run: { runId: number; trainingRunId: string; purpose: string; admission: { grade: string; decision: string } } } | null = null;
      try {
        gate = openGatedTrainingRun(getDatabase(), {
          processCode: pc,
          sourceKind: 'task_archive',
          sourceReference: `task_archive:${groupBuilt.map(b => b.sample._task_id).filter(v => typeof v === 'number').sort((a, b2) => (a as number) - (b2 as number)).join(',')}`,
          // J21：归档任务样本若带来源回执，按回执 × 字段查质量等级（与导入链落库口径一致）。
          entities: assessableEntitiesForFeatureKeys(getDatabase(), [...featureColSet],
            [...new Set(groupBuilt.flatMap(b => {
              const ids = (b.sample as Record<string, unknown>)._source_import_receipt_ids;
              return Array.isArray(ids) ? ids.map(id => Number(id)) : [];
            }).filter(id => Number.isSafeInteger(id) && id > 0))].sort((a, b) => a - b)),
          facts: {
            sample_count: groupSamples.length,
            feature_cols: [...featureColSet].sort(),
            label_cols: [...labelColSet].sort(),
            task_ids: groupBuilt.map(b => b.sample._task_id).filter(v => typeof v === 'number').sort((a, b2) => (a as number) - (b2 as number)),
          },
          createdBy: actor.name,
          dataOrigin: mergeTrainingDataOrigins(groupSamples.map(sample => sample._data_origin)),
          actorUserId: actor.userId ?? null,
          purpose: trainingPurpose,
          // Z1 D1 装机实测：收据必须声明本次训练的特征列与目标列（与上面送给侧车 setSchema 的同一份）。
          // J34 只给数据接入的两条入池路径补了这两项，本入口漏了 ⇒ 注册闸第一步即拒
          // 「训练配置未声明特征/目标字段，注册已阻断」——从已完成任务训练出来的模型永远注册不了。
          trainingConfig: {
            validation, entry: 'ml:trainFromArchived',
            feature_field_codes: [...featureColSet].sort(), target_field_codes: [...labelColSet].sort(),
          },
        });
      } catch (error) {
        const message = isTrainingAdmissionBlocked(error)
          ? `训练准入未通过：${(error as Error).message}`
          : `训练准入检查失败：${error instanceof Error ? error.message : String(error)}`;
        perProcess.push({ process_code: pc, sample_count: groupSamples.length, ok: false, error: message });
        lastError = message;
        continue;
      }
      let recorded;
      try {
        const qualityVersions = Array.from(new Set(groupSamples.map(sample =>
          typeof sample._quality_rule_version === 'string' && sample._quality_rule_version.trim()
            ? sample._quality_rule_version.trim()
            : 'not-declared',
        ))).sort();
        recorded = recordTrainingSnapshot({
          processCode: pc,
          samples: groupSamples,
          featureFieldCodes: [...featureColSet],
          targetFieldCodes: [...labelColSet],
          qualityRuleVersion: `quality-rules:${qualityVersions.join(',')}`,
          codeVersion: 'ml-snapshot-builder:v1',
          modelSchemaVersion: `features:${[...featureColSet].sort().join(',')}|targets:${[...labelColSet].sort().join(',')}`,
          createdByName: actor.name,
          // J86：训练收据、不可变快照、池样本与血缘消费必须共享同一来源判定，
          // 否则候选/运行层虽标为 IMPORTED，底层训练证据仍会默认成 LEGACY_EXISTING。
          dataOrigin: mergeTrainingDataOrigins(groupSamples.map(sample => sample._data_origin)),
          // V6.1 M9：训练快照记录特征契约哈希，快照-契约可追溯（PLAN §8.8 模型注册时的 schema hash）。
          windowFeatureSchemaHash: WINDOW_FEATURE_SCHEMA_CURRENT_HASH,
        });
      } catch (error) {
        const message = `SQLite 训练快照写入失败：${error instanceof Error ? error.message : String(error)}`;
        // 收据已开；快照失败也必须写回失败态并释放候选，否则该数据集因 UNIQUE 约束永久不可重训。
        try { finishTrainingRun(getDatabase(), { runId: gate.run.runId, ok: false, failureReason: message, actorName: actor.name }); } catch { /* 写回失败不覆盖原始错误 */ }
        perProcess.push({ process_code: pc, sample_count: groupSamples.length, ok: false, error: message });
        lastError = message;
        continue;
      }
      // Python data_pool.json 仅作为运行缓存：每次从 SQLite 有效快照重建完整工艺池，
      // 并 replace_pool，确保 stale/revoked 样本不会在 Python 进程中残留。
      const sqlitePool = rebuildMlPoolFromSqlite(pc);
      // M6：同一 training_run_id 贯穿 ML 调用与收据，Python 侧据此关联本次训练。
      const r = await mlBridgeService.trainFromSamples(sqlitePool, pc, gate.run.trainingRunId, true,
        WINDOW_FEATURE_SCHEMA_CURRENT_HASH);
      const pooled = !!(r && typeof r === 'object' && (r as any).status !== 'error' && (r as any).ok !== false);
      // V6.7 J28：`/train` 只保证**入池**成功，训练在侧车后台线程里跑。
      // 拿入池结果当训练结果，"样本不足/未配置 Schema 根本没训"会被记成 validated。
      const outcome = pooled ? await mlBridgeService.awaitTrainingOutcome(pc) : null;
      const ok = pooled && !!outcome?.trained;
      const failureDetail = !pooled
        ? ((r as any)?.error || '训练失败')
        : (outcome?.timedOut ? `训练未在预算内完成：${outcome.message}` : (outcome?.message || '训练未完成'));
      try {
        const receipt = await taskTrainingReceiptMetrics(ok, gate.run.trainingRunId, pc,
          { sample_count: sqlitePool.length, snapshot_id: recorded.snapshot_id, ...(outcome?.metrics || {}) }, sqlitePool.length);
        finishTrainingRun(getDatabase(), {
          runId: gate.run.runId, ok, actorName: actor.name,
          metrics: receipt.metrics, artifactPaths: receipt.artifactPaths,
          // V6.7 J35：只写 mode 不构成数据集验证收据——注册闸要的是 passed + 同一份数据的哈希。
          // 这条入口原先同样过不了注册；验证口径并进收据一起写，两件事都不丢。
          validation: {
            ...datasetValidationReceipt(getDatabase(), gate.run.runId, gate.run.admission),
            mode: validation.mode,
          },
          failureReason: ok ? null : failureDetail,
        });
      } catch (e) { log.warn(`[M6] 训练收据写回失败（训练结果不受影响）: ${e}`); }
      perProcess.push({
        process_code: pc,
        sample_count: sqlitePool.length,
        ok,
        snapshot_id: recorded.snapshot_id,
        training_run_id: gate.run.trainingRunId,
        purpose: gate.run.purpose,
        admission_grade: gate.run.admission.grade,
        error: ok ? undefined : failureDetail,
      });
      if (ok) anyStarted = true; else lastError = failureDetail || lastError;
    }

    // G2：训练成功后清零 EWMA 偏差状态，重新积累
    if (anyStarted) {
      try {
        biasCorrectionService.clearBiasForTargets(); // 清全部目标字段
      } catch (e) {
        log.warn(`[G2] 清零 EWMA 偏差失败（忽略）: ${e}`);
      }
    }

    if (!anyStarted) {
      return { ok: false, error: lastError || '训练启动失败', _per_process: perProcess };
    }
    return {
      ok: true,
      status: 'training',
      message: `已按 ${groups.size} 个工艺分组启动训练（共 ${batchDedupedBuilt.length} 条样本）`,
      _per_process: perProcess,
      _sentinel_manual: manualExcludeCount,
      _sentinel_deduped: dedupeCount,
      _production_batch_deduped: batchDedupeCount,
    };
  });

  // ML 服务健康检查（强制刷新，不用缓存）
  ipcMain.handle('ml:health', async () => {
    try {
      const health = await mlBridgeService.getHealthStatus(true);
      return {
        healthy: health.service_state !== 'failed',
        pid: null,
        state: health.service_state,
        readiness_code: health.readiness_code,
        readiness_message: health.readiness_message,
        retryable: health.retryable,
        ml_available: health.ml_available,
        model_loaded: health.model_loaded,
      };
    } catch (error) {
      return {
        healthy: false,
        pid: null,
        state: 'failed',
        readiness_code: 'ML_SERVICE_UNREACHABLE',
        readiness_message: error instanceof Error ? error.message : String(error),
        retryable: true,
        ml_available: null,
        model_loaded: false,
      };
    }
  });

  // W4-1：查询 ML 进程状态（运行中 / 用户停止 / 重启次数 / 已达上限）
  ipcMain.handle('ml:getStatus', () => getMlStatus());

  // W4-1：用户主动停止 ML 服务（设置停止锁，exit 事件不自动拉起）
  ipcMain.handle('ml:stop', () => {
    setMlUserStopped(true);
    stopMlService();
    return { ok: true };
  });

  // 手动重启 ML 服务
  ipcMain.handle('ml:restart', async () => {
    try {
      setMlUserStopped(false); // W4-1：清除停止锁
      stopMlService();
      await new Promise(r => setTimeout(r, 800)); // 等待进程退出
      startMlService();
      // 等待服务就绪：最多 30 秒，每 500ms 检查一次。
      // 放宽到 30s 的原因：PyInstaller onefile 打包的 ml_server.exe（121MB）首次启动需
      // 解压到 _MEI 临时目录 + import xgboost/sklearn/shap/scipy 等重型库，冷启动常需
      // 10~20 秒。旧的 8 秒窗口会在 exe 仍在初始化时就误报"启动失败"，用户重复点击
      // 重启 → taskkill 掐断正在解压的进程 → 残留 _MEI 目录 + 端口竞争 → 反复重启死循环。
      for (let i = 0; i < 60; i++) {
        await new Promise(r => setTimeout(r, 500));
        const ok = await mlBridgeService.isHealthy();
        if (ok) return { ok: true, message: 'ML 服务已成功重启' };
      }
      return { ok: false, message: 'ML 服务重启超时（30秒）：若使用打包 exe，冷启动较慢可稍后再试；或在「系统设置 > ML」配置已安装依赖的 Python 以改用更快的脚本模式' };
    } catch (err) {
      return { ok: false, message: String(err) };
    }
  });

  // ADV-5：读取特征谱系记录（按 added_at 升序）
  ipcMain.handle('ml:getFeatureLineage', (_event) => {
    const db = getDatabase();
    return db.prepare(`
      SELECT id, feature_code, feature_name, source_table, transformation,
             added_at, deprecated_at, model_version_range
      FROM feature_lineage
      ORDER BY added_at ASC
    `).all();
  });

  ipcMain.handle('ml:reverseInfer', async (_event, payload: Record<string, unknown>) => {
    // DR-4：令牌桶限流（反推计算较重，防止并发滥用）
    if (!ctx.sensitiveIpcLimiter.tryRemoveTokens(1)) {
      auditRepository.writeAuditLog({ action_code: 'IPC_RATE_LIMIT_HIT', action_target_type: 'system', action_target_id: 0, operator_name: '未知', detail_json: JSON.stringify({ op: 'ml:reverseInfer' }) });
      return { ok: false, errorCode: 'IPC_RATE_LIMIT_EXCEEDED', error: '调用过于频繁，请稍后再试（每分钟最多 30 次）' };
    }
    // P1-01：process_code 缺失时不得下发——ML 端缺省会回退默认工艺（ml/server.py:117），
    //   拿针状焦模型给别的工艺反算，结果看似正常实则整体错误。此前这里是一句盲 `as` 强转，
    //   类型里也没有 process_code，等于两头都没人把关（2026-07-19 修）。
    const revProcessCode = payload['process_code'];
    if (typeof revProcessCode !== 'string' || !revProcessCode.trim()) {
      return { ok: false, errorCode: 'ML_REVERSE_NO_PROCESS', error: '未指定所属工艺（process_code），拒绝反算以避免落入默认工艺模型' };
    }
    return mlBridgeService.reverseInfer({
      ...payload,
      process_code: revProcessCode.trim(),
    } as Parameters<typeof mlBridgeService.reverseInfer>[0]);
  });

  // #24 异步反算：提交（受限流，发起一次后台优化）
  ipcMain.handle('ml:reverseInferSubmit', async (_event, payload: Record<string, unknown>) => {
    if (!ctx.sensitiveIpcLimiter.tryRemoveTokens(1)) {
      auditRepository.writeAuditLog({ action_code: 'IPC_RATE_LIMIT_HIT', action_target_type: 'system', action_target_id: 0, operator_name: '未知', detail_json: JSON.stringify({ op: 'ml:reverseInferSubmit' }) });
      return { ok: false, errorCode: 'IPC_RATE_LIMIT_EXCEEDED', error: '调用过于频繁，请稍后再试（每分钟最多 30 次）' };
    }
    return mlBridgeService.reverseInferSubmit(payload);
  });

  // #24 异步反算：轮询状态（轻量、不限流——前端每秒轮询）
  ipcMain.handle('ml:reverseInferStatus', async (_event, processCode?: string) => {
    return mlBridgeService.reverseInferStatus(processCode);
  });

  // #24 异步反算：取消当前任务
  ipcMain.handle('ml:reverseInferCancel', async (_event, processCode?: string) => {
    return mlBridgeService.reverseInferCancel(processCode);
  });

  /** V6.2 O2：统一候选信封入口；独立预测只在主进程调用 predictEphemeral。 */
  ipcMain.handle('ml:admitCandidates', async (_event, payload: unknown) => {
    try {
      ctx.requireAuth();
      const actor = ctx.actor();
      if (!ctx.sensitiveIpcLimiter.tryRemoveTokens(1)) return ipcErr('IPC_RATE_LIMIT_EXCEEDED', '候选准入调用过于频繁');
      const parsed = parseIpcInput(candidateAdmissionIpcSchema, payload);
      if (!parsed.ok) return parsed.result;
      const manifestId = parsed.data.manifest_id;
      const envelopes = parsed.data.candidates;
      ctx.assertEntityAccess('run_manifest', manifestId, 'execute');
      const db = getDatabase();
      const manifest = db.prepare(`SELECT m.task_id,m.evidence_snapshot_id,t.process_code
        FROM decision_run_manifests m LEFT JOIN analysis_tasks t ON t.id=m.task_id WHERE m.id=?`).get(manifestId) as {
        task_id: number | null; evidence_snapshot_id: string | null; process_code: string | null;
      } | undefined;
      if (!manifest?.task_id || !manifest.evidence_snapshot_id || !manifest.process_code) return ipcErr('CANDIDATE_SCOPE_INCOMPLETE', 'manifest 缺少 task/process/evidence 作用域');
      ctx.assertEntityAccess('task', manifest.task_id, 'execute');
      const governanceScope = governanceService.resolveResourceScope('DECISION_CANDIDATE', String(manifestId));
      const governance = governanceService.assertAccess({
        userId: actor.userId,
        name: actor.name,
        role: actor.role,
      }, {
        action: 'CREATE',
        resource_type: 'DECISION_CANDIDATE',
        resource_id: String(manifestId),
        scope: governanceScope,
      });
      const candidateEnvelopes = envelopes as unknown as DecisionCandidateEnvelope[];
      const requiredFields = [...new Set(candidateEnvelopes.flatMap(envelope => Array.isArray(envelope.variables)
        ? envelope.variables.map(variable => variable?.field_code).filter((field): field is string => typeof field === 'string' && field.trim().length > 0)
        : []))];
      const operation = candidateEnvelopes.some(envelope => envelope.source === 'DE_STRATEGY') ? 'STRATEGY_POINT' : 'GPBO';
      const constraintSet = constraintCompilerService.compileForProcess(manifest.process_code, {
        operation, taskId: manifest.task_id, snapshotRef: manifest.evidence_snapshot_id, requiredFields,
      }, db);
      const taskDetail = processRepository.getTaskDetail(manifest.task_id);
      let baseContext: Record<string, unknown> | null = null;
      try {
        if (taskDetail) baseContext = taskContextBuilder.build(taskDetail) as unknown as Record<string, unknown>;
      } catch { baseContext = null; }
      const result = await candidateAdmissionService.admitBatchWithPredictor({
        manifest_id: manifestId,
        actor: { user_id: actor.userId, name: actor.name },
        governance: { ...governance, scope: governanceScope },
        candidates: candidateEnvelopes.map(envelope => ({ envelope, constraint_set: constraintSet })),
      }, async envelope => {
        if (!baseContext) return null;
        try {
          const context = applyCandidateOverrides(JSON.parse(JSON.stringify(baseContext)), Object.fromEntries(envelope.variables.map(variable => [variable.field_code, variable.to_value])));
          const output = await mlBridgeService.predictEphemeral({ task_id: manifest.task_id as number, context_json: context as Record<string, unknown> });
          return parseIndependentPrediction(output as unknown as Record<string, unknown>, envelope);
        } catch { return null; }
      }, db, () => {
        const current = ctx.actor();
        if (current.userId !== actor.userId) {
          const error = new Error('候选准入期间主进程会话已切换，拒绝以旧会话落账') as Error & { code: string };
          error.code = 'SESSION_ACTOR_CHANGED';
          throw error;
        }
      });
      return ipcOk(result);
    } catch (error) {
      const value = error as { code?: string; message?: string };
      return ipcErr(value.code || 'CANDIDATE_ADMISSION_FAILED', value.message || '候选准入失败');
    }
  });

  ipcMain.handle('ml:driftStatus', async (_event, context: Record<string, unknown>, processCode?: string) => {
    return mlBridgeService.driftStatus(context, processCode);
  });

  // P5-4/G4/C2b：主动采样建议。必须明确工艺；步限基准优先使用调用方显式值，
  // 缺省时只从该工艺最新任务的权威 actual_value 补齐，绝不以训练中位数冒充当前工况。
  ipcMain.handle('ml:suggestSampling', async (_event, opts?: { acquisition?: 'ei' | 'explore' | 'auto'; topK?: number; target?: string; currentValues?: Record<string, unknown>; processCode?: string }) => {
    try { licenseService.requireFeature('active.sampling'); } catch (e) {
      return ipcErr('FEATURE_NOT_LICENSED', (e as Error).message);
    }
    try {
      const db = getDatabase();
      const processCode = typeof opts?.processCode === 'string' && opts.processCode.trim() ? opts.processCode.trim() : '';
      if (!processCode) return ipcErr('PROCESS_CODE_REQUIRED', '主动采样必须先选择所属工艺，拒绝回退默认模型');
      // O1：边界/步限/硬机理统一由主进程约束编译器生成，renderer/ML 不能覆盖工业事实源。
      const constraintSet = constraintCompilerService.compileForProcess(processCode, { operation: 'GPBO' }, db);
      if (constraintSet.status === 'BLOCKED') {
        return ipcErr('CONSTRAINT_COMPILATION_FAILED', `候选域已阻断：${constraintSet.failure_codes.join(',')}`);
      }
      const bounds: Record<string, [number, number]> = { ...constraintSet.adapters.gpbo.bounds };
      const frows = db.prepare(
        "SELECT field_code, safe_range_min AS lo, safe_range_max AS hi, max_step_change, precision_abs FROM field_dictionary " +
        "WHERE (process_code = ? OR process_code IS NULL) AND field_category = 'process' " +
        "AND safe_range_min IS NOT NULL AND safe_range_max IS NOT NULL AND safe_range_max > safe_range_min"
      ).all(processCode) as Array<{ field_code: string; lo: number; hi: number; max_step_change: number | null; precision_abs: number | null }>;
      const maxStepChange: Record<string, number> = { ...constraintSet.adapters.gpbo.max_step_change };
      const uncertainty: Record<string, number> = {};
      for (const r of frows) {
        if (r.precision_abs !== null && Number.isFinite(r.precision_abs) && r.precision_abs >= 0) uncertainty[r.field_code] = r.precision_abs;
      }
      const precisionRows = db.prepare(
        "SELECT field_code, precision_abs FROM field_dictionary WHERE (process_code = ? OR process_code IS NULL) AND precision_abs IS NOT NULL"
      ).all(processCode) as Array<{ field_code: string; precision_abs: number }>;
      for (const row of precisionRows) if (Number.isFinite(row.precision_abs) && row.precision_abs >= 0) uncertainty[row.field_code] = row.precision_abs;
      const limits: Record<string, [number, number]> = {};
      for (const row of constraintSet.adapters.what_if.limits) limits[row.field_code] = [row.min, row.max];
      if (Object.keys(bounds).length === 0) {
        return ipcErr('NO_ADJUSTABLE_FIELDS', '无可调参数字段：请在字段字典为工艺类字段配置 safe_range（安全操作区间）');
      }
      const mechanismConstraints = constraintSet.adapters.gpbo.mechanism_constraints.map((item, index) => ({
        id: index + 1,
        name: item.constraint_id,
        expr: item.expr,
        criterion_type: 'boolean' as const,
        range_lo: null,
        range_hi: null,
      }));
      const currentValues: Record<string, number> = {};
      for (const [key, value] of Object.entries(opts?.currentValues || {})) {
        const numeric = typeof value === 'number' ? value : parseFloat(String(value));
        if (Number.isFinite(numeric)) currentValues[key] = numeric;
      }
      const latestRows = db.prepare(`SELECT v.field_code, v.actual_value
        FROM task_process_metric_values v
        JOIN analysis_tasks t ON t.id = v.task_id
        WHERE t.process_code = ? AND v.actual_value IS NOT NULL
        ORDER BY CASE WHEN v.sampled_at IS NULL THEN 1 ELSE 0 END, v.sampled_at DESC, t.updated_at DESC, v.id DESC`
      ).all(processCode) as Array<{ field_code: string; actual_value: number }>;
      for (const row of latestRows) {
        if (currentValues[row.field_code] === undefined && Number.isFinite(row.actual_value)) currentValues[row.field_code] = row.actual_value;
      }
      const res = await mlBridgeService.suggestSampling({
        bounds, limits, max_step_change: maxStepChange, uncertainty, mechanism_constraints: mechanismConstraints, current_values: currentValues,
        acquisition: opts?.acquisition || 'auto',
        top_k: Math.min(Math.max(parseInt(String(opts?.topK ?? 5), 10) || 5, 1), 10),
        ...(opts?.target ? { target: opts.target } : {}), process_code: processCode,
        constraint_set_sha256: constraintSet.content_sha256,
      });
      // 主进程最终放行闸：即便 ML 服务发生契约回退，也绝不将没有通过区间校核的建议交给 UI。
      if (res.ok && Array.isArray(res.suggestions) && res.suggestions.some((item) => item.interval_validation?.passed !== true)) {
        return ipcOk({ ...res, suggestions: [], constraint_blocked: true, constraint_reason: 'MECHANISM_INTERVAL_VALIDATION_MISSING' });
      }
      return ipcOk(res);
    } catch (e) {
      return ipcErr('SUGGEST_SAMPLING_FAILED', (e as Error).message);
    }
  });

  // G5 机理发现（ml:discoverCorrelations / ml:dataPoolColumns）已拆到 ./ml-discovery.ts（R14 ⑤）

  ipcMain.handle('ml:exportExperimentPlanCsv', async (_event, input: ExperimentPlanInput) => {
    try {
      const db = getDatabase();
      const codes = (Array.isArray(input?.fields) ? input.fields : [])
        .map((f) => String(f.field_code || '').trim())
        .filter(Boolean);
      if (codes.length < 2 || codes.length > 4) return ipcErr('INVALID_PARAM', '请选择 2-4 个参数字段');
      const placeholders = codes.map(() => '?').join(',');
      const rows = db.prepare(
        `SELECT field_code, field_name, unit, safe_range_min, safe_range_max FROM field_dictionary WHERE field_code IN (${placeholders})`
      ).all(...codes) as Array<{ field_code: string; field_name: string | null; unit: string | null; safe_range_min: number | null; safe_range_max: number | null }>;
      const meta: Record<string, { field_name?: string | null; safe_range_min?: number | null; safe_range_max?: number | null; unit?: string | null }> = {};
      for (const r of rows) meta[r.field_code] = r;
      const plan = buildExperimentPlanCsvForTest(input, meta);
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出试验表 CSV',
        defaultPath: path.join(process.env.USERPROFILE || process.cwd(), 'Desktop', 'experiment_plan_' + new Date().toISOString().slice(0, 10) + '.csv'),
        filters: [{ name: 'CSV 表格', extensions: ['csv'] }],
      });
      if (canceled || !filePath) return ipcOk({ canceled: true });
      fs.writeFileSync(filePath, '\uFEFF' + plan.csv, 'utf8');
      auditRepository.writeAuditLog({
        action_code: 'ML_EXPERIMENT_PLAN_EXPORTED',
        action_target_type: 'ml',
        action_target_id: 0,
        operator_name: '系统',
        detail_json: JSON.stringify({ path: path.basename(filePath), rowCount: plan.rowCount, mode: plan.mode, fields: plan.fields }),
      });
      return ipcOk({ ...plan, path: filePath });
    } catch (e) {
      return ipcErr('EXPERIMENT_PLAN_EXPORT_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('ml:handleDiscoveredFormula', (_event, action: 'baseline' | 'knowledge' | 'discard', payload: Record<string, unknown>) => {
    try {
      const target = String(payload?.target || '').trim();
      const formula = String(payload?.formula || '').trim();
      const inputs = Array.isArray(payload?.inputs) ? payload.inputs.map(String).filter(Boolean) : [];
      if (!target || !formula) return ipcErr('INVALID_PARAM', '缺少目标或公式');
      const baseEntry = {
        action,
        target,
        inputs,
        formula,
        criterion: payload?.criterion ?? null,
        train_r2: payload?.train_r2 ?? null,
        cv_r2: payload?.cv_r2 ?? null,
        terms: Array.isArray(payload?.terms) ? payload.terms : [],
        process_code: payload?.process_code ?? null,
      };
      if (action === 'knowledge') {
        const doc = localKnowledgeRepository.addDoc({
          doc_type: 'other',
          doc_class: 'plant_doc',
          title: `机理发现候选式：${target}`,
          related_field_codes: [target, ...inputs],
          citation_label: '[ML-SINDy]',
          content_full: [
            `目标字段：${target}`,
            `候选输入：${inputs.join(', ') || '无'}`,
            `公式：${formula}`,
            `准则：${payload?.criterion ?? ''}`,
            `训练R2：${payload?.train_r2 ?? ''}`,
            `CV R2：${payload?.cv_r2 ?? ''}`,
            '',
            '说明：本条由本地机理发现生成，仅作为工程师复核线索。'
          ].join('\n'),
        });
        appendDiscoveredFormulaRegistry({ ...baseEntry, knowledge_doc_uuid: doc.doc_uuid });
        auditRepository.writeAuditLog({
          action_code: 'ML_DISCOVERED_FORMULA_TO_KNOWLEDGE',
          action_target_type: 'local_knowledge',
          action_target_id: doc.id,
          operator_name: '系统',
          detail_json: JSON.stringify({ target, formula }),
        });
        return ipcOk({ doc_uuid: doc.doc_uuid });
      }
      const saved = appendDiscoveredFormulaRegistry({ ...baseEntry, status: action === 'baseline' ? 'adopted_baseline_candidate' : 'discarded' });
      auditRepository.writeAuditLog({
        action_code: action === 'baseline' ? 'ML_DISCOVERED_FORMULA_ADOPTED' : 'ML_DISCOVERED_FORMULA_DISCARDED',
        action_target_type: 'ml',
        action_target_id: 0,
        operator_name: '系统',
        detail_json: JSON.stringify({ target, formula, registry_id: saved.id }),
      });
      return ipcOk({ registry_entry: saved, needs_retrain: action === 'baseline' });
    } catch (e) {
      return ipcErr('DISCOVER_FORMULA_ACTION_FAILED', (e as Error).message);
    }
  });

  // P2-T9：样本分层统计（A/B/C 类样本数与平均权重）
  ipcMain.handle('ml:sampleClassStats', (_event) => {
    return recommendationRepository.getSampleClassStats();
  });

  // V5.5 M3：TrustScore 只是一项可信度指标，不是概率。本只读报告把已闭环任务按
  // score 分箱，呈现实测的严格区间命中与专家采纳事实；没有可关联 score 时明确 unavailable。
  ipcMain.handle('ml:getTrustScoreCalibrationReport', (_event) => {
    const db = getDatabase();
    const rows = db.prepare(`
      WITH latest_feedback AS (
        SELECT ef.*
        FROM execution_feedbacks ef
        INNER JOIN (
          -- id 是本地 SQLite 单调主键；避免同秒/同毫秒时间戳并列时把一个任务重复计入分箱。
          SELECT task_id, MAX(id) AS latest_id
          FROM execution_feedbacks
          GROUP BY task_id
        ) latest
          ON latest.latest_id = ef.id
      )
      SELECT
        lf.task_id,
        t.production_batch_id,
        COALESCE(lf.feedback_time, lf.created_at) AS event_time,
        lf.actual_values_json,
        mp.prediction_json,
        CASE
          WHEN EXISTS (
            SELECT 1 FROM recommendations accepted
            WHERE accepted.task_id = lf.task_id
              AND accepted.expert_decision_status IN ('accepted', 'partially_accepted')
          ) THEN 1
          WHEN EXISTS (
            SELECT 1 FROM recommendations decided
            WHERE decided.task_id = lf.task_id
              AND decided.expert_decision_status IN ('accepted', 'partially_accepted', 'rejected')
          ) THEN 0
          ELSE NULL
        END AS adopted
      FROM latest_feedback lf
      INNER JOIN analysis_tasks t ON t.id = lf.task_id
      INNER JOIN ml_prediction_results mp ON mp.task_id = lf.task_id
      ORDER BY COALESCE(lf.feedback_time, lf.created_at) DESC
      LIMIT 500
    `).all() as Array<{
      task_id: number;
      production_batch_id: string | null;
      event_time: string | null;
      actual_values_json: string | null;
      prediction_json: string | null;
      adopted: number | null;
    }>;
    return buildTrustScoreCalibrationReport(rows);
  });

  // P6-11 预测-实绩看板：查询预测值与反馈实绩，计算区间覆盖率和 MAE
  ipcMain.handle('ml:getPerformanceReport', (_event) => {
    const db = getDatabase();
    // 取有 ml_prediction_results 且有 actual_values_json 的任务（通过 task_id 关联）
    const rows = db.prepare(`
      SELECT
        ef.task_id,
        ef.feedback_time,
        ef.actual_values_json,
        mp.prediction_json
      FROM execution_feedbacks ef
      JOIN ml_prediction_results mp ON mp.task_id = ef.task_id
      WHERE ef.actual_values_json IS NOT NULL
        AND ef.actual_values_json != ''
      ORDER BY ef.feedback_time DESC
      LIMIT 200
    `).all() as Array<{ task_id: number; feedback_time: string; actual_values_json: string; prediction_json: string }>;

    // per-target 聚合：{ target: [{pred, q10, q90, actual, absErr, feedback_time}] }
    const byTarget: Record<string, Array<{ pred: number; q10: number | null; q90: number | null; actual: number; absErr: number; feedback_time: string; task_id: number }>> = {};

    for (const row of rows) {
      let actuals: Record<string, number>;
      let preds: Record<string, { value?: number; q10?: number; q90?: number }>;
      try {
        actuals = JSON.parse(row.actual_values_json);
        const payload = JSON.parse(row.prediction_json);
        // prediction_json 可能是数组格式（[{field_code,value,q10,q90}]）或对象格式
        const raw = (payload && typeof payload === 'object' && !Array.isArray(payload))
          ? (payload.predictions ?? payload)
          : payload;
        if (Array.isArray(raw)) {
          preds = {};
          for (const el of raw as Array<{ field_code?: string; field_name?: string; value?: number; predicted_value?: number; q10?: number; q90?: number }>) {
            const fc = el.field_code || el.field_name;
            const v = el.value ?? el.predicted_value;
            if (fc && typeof v === 'number') preds[fc] = { value: v, q10: el.q10, q90: el.q90 };
          }
        } else {
          preds = (raw && typeof raw === 'object') ? raw as Record<string, { value?: number; q10?: number; q90?: number }> : {};
        }
      } catch { continue; }

      for (const [target, actualVal] of Object.entries(actuals)) {
        if (typeof actualVal !== 'number' || !isFinite(actualVal)) continue;
        const p = preds[target];
        if (!p || typeof p.value !== 'number') continue;
        const pred = p.value;
        const q10 = typeof p.q10 === 'number' ? p.q10 : null;
        const q90 = typeof p.q90 === 'number' ? p.q90 : null;
        if (!byTarget[target]) byTarget[target] = [];
        byTarget[target].push({
          pred, q10, q90, actual: actualVal,
          absErr: Math.abs(pred - actualVal),
          feedback_time: row.feedback_time,
          task_id: row.task_id,
        });
      }
    }

    // 汇总：每个 target 的 coverage / MAE / n
    const targets = Object.entries(byTarget).map(([target, points]) => {
      const n = points.length;
      const mae = n > 0 ? points.reduce((s, p) => s + p.absErr, 0) / n : null;
      const covered = points.filter(p => p.q10 !== null && p.q90 !== null && p.actual >= p.q10 && p.actual <= p.q90).length;
      const totalWithInterval = points.filter(p => p.q10 !== null && p.q90 !== null).length;
      const coverage = totalWithInterval > 0 ? covered / totalWithInterval : null;
      return { target, n, mae, coverage, totalWithInterval, points };
    });

    return { ok: true, targets };
  });

  // ADV-4：K-Means 工况分群信息查询
  ipcMain.handle('ml:clusterInfo', async (_event, processCode?: string) => {
    return mlBridgeService.clusterInfo(processCode);
  });

  // ── ML 启动模式查询 ────────────────────────────────────────────────────────
  ipcMain.handle('ml:getBundleStatus', (_event) => {
    const bundlePath = getMlBundlePath();
    const { existsSync } = require('fs');
    const bundleExists = existsSync(bundlePath);
    // runMode：服务"实际正在以何种模式运行"（来自 bootstrap 真实记录），
    // 不能仅凭 exe 文件存在与否猜测——exe 文件可能存在但因陈旧被自愈回退到脚本模式。
    const { mode: runMode, command: runCommand } = getMlRunMode();
    return { bundleExists, bundlePath, runMode, runCommand };
  });

  ipcMain.handle('ml:getPythonPath', (_event) => {
    return (settingsRepository.get('ml_python_path') as string | null) || '';
  });

  ipcMain.handle('ml:setPythonPath', (_event, p: string) => {
    // I3 残余：设置 Python 可执行路径→下次 ML 启动会 spawn 该 exe（任意代码执行面），
    // ML 监控/系统设置页 admin-only，补服务层硬门（防 operator/破解 UI 指向恶意 exe）。
    // Z1 ㊿：非法输入此前直接 throw——invoke 被拒，两处调用方一处没接住（模型治理页：未捕获错误 + 未处理拒绝，
    // 用户什么提示都看不到）。改为按项目约定返回 ipcErr，调用方据 ok 判定。
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const trimmed = (p || '').trim();
    if (trimmed) {
      const isStdCmd = ['python', 'python3'].includes(trimmed);
      const isAbsolutePath = path.isAbsolute(trimmed);
      if (!isStdCmd && !isAbsolutePath) {
        return ipcErr('ML_PYTHON_PATH_INVALID', 'Python 路径必须是完整路径（例如 C:\\Python311\\python.exe）或标准命令 python / python3');
      }
    }
    settingsRepository.set('ml_python_path', trimmed);
    return ipcOk(true);
  });

  // ML 依赖探针：xgboost 等八个库齐全才算"可用于脚本模式"
  const ML_DEPS_IMPORT = 'import xgboost,sklearn,shap,scipy,pandas,numpy,openpyxl,joblib';
  const probePython = (exe: string): { version: string; hasDeps: boolean } => {
    let version = '';
    try {
      const ver = spawnSync(exe, ['--version'], { timeout: 8000, encoding: 'utf8' });
      if (!ver.error) version = ((ver.stdout || '') + (ver.stderr || '')).trim();
    } catch { /* ignore */ }
    let hasDeps = false;
    try {
      const probe = spawnSync(exe, ['-c', ML_DEPS_IMPORT], { timeout: 20000 });
      hasDeps = !probe.error && probe.status === 0;
    } catch { /* ignore */ }
    return { version, hasDeps };
  };

  // 浏览选择 Python 可执行文件（原生文件对话框），选定后即时探测版本与 ML 依赖
  ipcMain.handle('ml:browsePythonPath', async () => {
    const win = ctx.getMainWindow();
    const opts: Electron.OpenDialogOptions = {
      title: '选择 Python 可执行文件',
      properties: ['openFile'],
      filters: process.platform === 'win32'
        ? [{ name: 'Python', extensions: ['exe'] }, { name: '所有文件', extensions: ['*'] }]
        : [{ name: '所有文件', extensions: ['*'] }],
    };
    const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (result.canceled || !result.filePaths.length) return { canceled: true };
    const selected = result.filePaths[0];
    return { canceled: false, path: selected, ...probePython(selected) };
  });

  // 自动探测系统已安装的 Python：where/which + py 启动器 + 常见安装目录，逐个探针依赖
  ipcMain.handle('ml:autoDetectPython', async () => {
    const isWin = process.platform === 'win32';
    const candidates = new Set<string>();

    const collectFrom = (cmd: string, args: string[], picker: (line: string) => string | null) => {
      try {
        const r = spawnSync(cmd, args, { timeout: 8000, encoding: 'utf8' });
        if (!r.error && r.status === 0) {
          (r.stdout || '').split(/\r?\n/).forEach((line) => {
            const p = picker(line.trim());
            if (p && fs.existsSync(p)) candidates.add(p);
          });
        }
      } catch { /* ignore */ }
    };

    // where/which python|python3 → 直接给出可执行路径
    collectFrom(isWin ? 'where' : 'which', ['python'], (l) => l || null);
    collectFrom(isWin ? 'where' : 'which', ['python3'], (l) => l || null);
    if (isWin) {
      // py 启动器列出所有已注册解释器：行尾为 ...\pythonX.Y\python.exe
      collectFrom('py', ['-0p'], (l) => { const m = l.match(/([A-Za-z]:\\.+?python\.exe)\s*$/i); return m ? m[1] : null; });
      // 常见安装根目录扫描 Python3xx\python.exe
      const bases = [
        process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Python') : '',
        'C:\\',
        process.env.ProgramFiles || '',
      ].filter(Boolean);
      for (const base of bases) {
        try {
          for (const d of fs.readdirSync(base)) {
            if (/^Python3\d+/i.test(d)) {
              const p = path.join(base, d, 'python.exe');
              if (fs.existsSync(p)) candidates.add(p);
            }
          }
        } catch { /* ignore */ }
      }
    }

    const results = Array.from(candidates).map((p) => ({ path: p, ...probePython(p) }));
    // 有依赖的排前面，便于前端高亮推荐
    results.sort((a, b) => (b.hasDeps ? 1 : 0) - (a.hasDeps ? 1 : 0));
    const recommended = results.find((r) => r.hasDeps)?.path || (results[0]?.path ?? '');
    return { candidates: results, recommended };
  });

  // 在应用内触发 PyInstaller 打包，流式推送日志到渲染进程
  ipcMain.handle('ml:buildExe', async (_event) => {
    return new Promise<{ success: boolean; exitCode: number | null; error?: string }>((resolve) => {
      const mlDir = path.join(__dirname, '..', '..', '..', 'ml');
      const isWin = process.platform === 'win32';
      const script = isWin ? 'build_ml.bat' : 'build_ml.sh';
      // 用绝对路径调用脚本：不能依赖 cmd 在 cwd 里找 build_ml.bat——若环境设了
      // NoDefaultCurrentDirectoryInExePath，bare 文件名会报「'build_ml.bat' 不是内部或外部命令」
      // 致脚本根本没跑起来。加引号兼容路径含空格。
      const scriptAbs = path.join(mlDir, script);
      const shellCmd = isWin ? `"${scriptAbs}"` : `bash "${scriptAbs}"`;
      const pythonExe = resolvePythonExe(); // 公共函数：读设置 → 补全目录→exe

      const sendLog = (line: string) => {
        ctx.getMainWindow()?.webContents.send('ml:buildLog', line);
      };

      sendLog(`[工智策] 工作目录: ${mlDir}`);
      sendLog(`[工智策] Python: ${pythonExe}`);

      // 打包期间禁止 ML 服务自动重启，防止新进程锁住 dist\ml_server\ml_server.exe
      // 导致 PyInstaller COLLECT 阶段 PermissionError (exit 1)。
      // build_ml.bat 会自己 taskkill；这里先通过 Electron 正规路径停止，
      // 清除 restartTimer + 设置 mlBuildInProgress 标志让 exit 事件跳过重启逻辑。
      setMlBuildInProgress(true);
      stopMlService();

      const buildProcess = spawn(shellCmd, [], {
        cwd: mlDir,
        shell: true,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHON_EXE: pythonExe },
      });

      const onData = (data: Buffer) => {
        data.toString('utf8').split('\n').forEach((line) => {
          const l = line.trimEnd();
          if (l) sendLog(l);
        });
      };

      buildProcess.stdout?.on('data', onData);
      buildProcess.stderr?.on('data', onData);

      buildProcess.on('exit', (code) => {
        setMlBuildInProgress(false);
        const success = code === 0;
        sendLog(success ? '✅ 打包完成！' : `❌ 打包失败 (exit code: ${code})`);
        if (success) {
          // 打包成功后重置重启计数并启动新 exe
          resetMlRestartCount();
          startMlService();
        }
        resolve({ success, exitCode: code });
      });

      buildProcess.on('error', (err: Error) => {
        setMlBuildInProgress(false);
        sendLog('❌ 启动构建脚本失败: ' + err.message);
        resolve({ success: false, exitCode: -1, error: err.message });
      });
    });
  });

  // G3: 增益矩阵 — 中心差分法计算 ∂target_j/∂param_i
  // ephemeral 不落库；与 monotonic_json + SHAP 符号交叉检查
  ipcMain.handle('ml:computeGainMatrix', async (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'execute');
    ctx.requireAuth();
    const db = getDatabase();

    const taskDetail = processRepository.getTaskDetail(taskId);
    if (!taskDetail) return { ok: false, error: '任务不存在' };

    const contextPkg = taskContextBuilder.build(taskDetail);

    // 读取已存预测（提取目标字段 + SHAP 信息）。若无已存预测，则依赖在线 ML 服务跑一次
    // 临时基线预测（不落库）来确定目标字段——增益矩阵本就用 predictEphemeral 做扰动，
    // 不应仅因任务尚未在「预测查询」页存过结果就硬性阻断。
    // 把 ML 预测 JSON 归一化为 {field_code: 数值预测值}。
    // ML 服务返回 predictions 为数组（元素含 field_code + predicted_value）；兼容历史 object 键格式（{code:{value}}）。
    const normalizePredMap = (predictionJson: string): Record<string, number> => {
      const out: Record<string, number> = {};
      let parsed: unknown;
      try { parsed = JSON.parse(predictionJson); } catch { return out; }
      const root = (parsed ?? {}) as Record<string, unknown>;
      const preds = (root['predictions'] ?? root) as unknown;
      if (Array.isArray(preds)) {
        for (const el of preds) {
          const o = el as Record<string, unknown>;
          const fc = (o['field_code'] ?? o['field_name']) as string | undefined;
          const v = typeof o['predicted_value'] === 'number' ? (o['predicted_value'] as number)
                  : (typeof o['value'] === 'number' ? (o['value'] as number) : null);
          if (typeof fc === 'string' && fc.length > 0 && v !== null && isFinite(v)) out[fc] = v;
        }
      } else if (preds && typeof preds === 'object') {
        for (const [k, vObj] of Object.entries(preds as Record<string, unknown>)) {
          const o = (vObj ?? {}) as Record<string, unknown>;
          const v = typeof o['value'] === 'number' ? (o['value'] as number)
                  : (typeof o['predicted_value'] === 'number' ? (o['predicted_value'] as number) : null);
          if (v !== null && isFinite(v)) out[k] = v;
        }
      }
      return out;
    };

    const existingPred = processRepository.getMLPrediction(taskId);
    let targetFieldCodes: string[] = [];
    if (existingPred && existingPred.prediction_json) {
      targetFieldCodes = Object.keys(normalizePredMap(existingPred.prediction_json));
    }

    if (targetFieldCodes.length === 0) {
      try {
        const baselineOut = await mlBridgeService.predictEphemeral({
          task_id: taskId,
          context_json: JSON.parse(JSON.stringify(contextPkg)) as Record<string, unknown>,
        });
        targetFieldCodes = Object.keys(normalizePredMap(baselineOut.prediction_json));
      } catch (e) {
        // error 为可翻译模板（{detail} 占位由前端 t() 插值），detail 为后端原始诊断信息
        // Z1 ㊿：原先一律报「ML 服务未就绪或模型未训练」——装机实测真因是随包模型的特征契约版本已停用（服务就绪、模型也训练过），
        // 照着排查服务只会白费功夫。按诊断把真因分出来（阻断原因必须指名真因）。
        const detail = ((e as Error)?.message || '');
        if (/window_feature_schema_version_unsupported|window_feature_schema_hash_mismatch|特征契约/.test(detail)) {
          return { ok: false, error: '当前模型的特征契约版本已停用，系统拒绝用它预测，无法计算增益矩阵；需要用本厂数据重新训练模型（{detail}）', detail };
        }
        if (/ECONNREFUSED|fetch failed|ML_UNAVAILABLE|未就绪|not ready/i.test(detail)) {
          return { ok: false, error: 'ML 服务未就绪，无法计算增益矩阵（{detail}）', detail };
        }
        return { ok: false, error: '模型预测失败，无法计算增益矩阵（{detail}）', detail };
      }
    }

    if (targetFieldCodes.length === 0) {
      // 精准诊断：区分「该工艺模型未训练」与「已训练但本任务无可预测目标」，并回报实际路由的工艺，便于排障。
      const taskProcessRow = db.prepare('SELECT process_code FROM analysis_tasks WHERE id = ?').get(taskId) as { process_code?: string | null } | undefined;
      const procLabel = (taskProcessRow && taskProcessRow.process_code) ? taskProcessRow.process_code : 'needle_coke（默认）';
      try {
        const st = await mlBridgeService.getTrainStatus((taskProcessRow && taskProcessRow.process_code) || undefined);
        if (!st.model_loaded || (st.targets || []).length === 0) {
          return { ok: false, error: '工艺模型尚未训练（或无目标字段），无法计算增益矩阵。请到 ML 监控页对该工艺训练模型后再试（{detail}）', detail: '工艺：' + procLabel };
        }
        // 模型已训练且有目标，但本任务上下文未命中任何目标 → 目标字段未导入到本任务
        return { ok: false, error: '模型已训练但本任务未包含其目标字段，无法计算增益矩阵。请从工艺图谱导入对应「产品口 (sink)」节点后再试（{detail}）', detail: '工艺：' + procLabel + '；模型目标：' + (st.targets || []).join('、') };
      } catch {
        return { ok: false, error: '模型未产出任何数值目标，无法计算增益矩阵（请确认模型已训练并配置了目标字段；{detail}）', detail: '工艺：' + procLabel };
      }
    }

    // 目标字段元数据（用于计算 σ 阈值）
    const targetMeta: Record<string, { name: string; unit: string; safeRangeMin: number | null; safeRangeMax: number | null }> = {};
    for (const tc of targetFieldCodes) {
      const row = db.prepare('SELECT field_name, unit, safe_range_min, safe_range_max FROM field_dictionary WHERE field_code = ?').get(tc) as
        { field_name: string | null; unit: string | null; safe_range_min: number | null; safe_range_max: number | null } | undefined;
      targetMeta[tc] = {
        name: row?.field_name ?? tc,
        unit: row?.unit ?? '',
        safeRangeMin: row?.safe_range_min ?? null,
        safeRangeMax: row?.safe_range_max ?? null,
      };
    }

    // 参数字段：取有 actual_value/current_value 且 field_dictionary 有 safe_range 的字段。
    // 【修复 #22②】此前读 contextPkg['process_metric_values']——但 taskContextBuilder.build() 从不产出
    //   该扁平键（工艺参数嵌在 layer3_process_dynamic[].stages[].units[].metrics[]），致 procMetrics 恒空、
    //   任何任务都误报「没有可分析的工艺参数」。改为直接读 taskDetail.process_metric_values（getTaskDetail
    //   返回的扁平实测数组，含 field_code + actual_value），与增益矩阵的「逐字段实测值」语义一致。
    const procMetrics = (Array.isArray((taskDetail as unknown as Record<string, unknown>)['process_metric_values'])
      ? (taskDetail as unknown as Record<string, unknown>)['process_metric_values']
      : []) as Array<Record<string, unknown>>;

    // 排除派生列
    const DERIVED_SUFFIXES = ['__rate', '__accel', '__dev', '__std', '__cyc_max', '__cyc_min', '__cyc_mean', '__cyc_rise_rate', '__cyc_integral'];
    const isDerived = (fc: string) => DERIVED_SUFFIXES.some((s) => fc.endsWith(s));

    type ParamInfo = { fieldCode: string; fieldName: string; unit: string; currentValue: number; lo: number; hi: number; monotonicJson: Record<string, number> | null; shapSign: number | null };
    const params: ParamInfo[] = [];

    for (const m of procMetrics) {
      const fc = m['field_code'] as string;
      if (!fc || isDerived(fc)) continue;
      const curVal = typeof m['actual_value'] === 'number' ? m['actual_value'] : (typeof m['current_value'] === 'number' ? m['current_value'] : null);
      if (curVal === null || !isFinite(curVal)) continue;

      const fieldRow = db.prepare('SELECT field_name, unit, safe_range_min, safe_range_max, monotonic_json FROM field_dictionary WHERE field_code = ?').get(fc) as
        { field_name: string | null; unit: string | null; safe_range_min: number | null; safe_range_max: number | null; monotonic_json: string | null } | undefined;
      if (!fieldRow || fieldRow.safe_range_min === null || fieldRow.safe_range_max === null) continue;
      const lo = fieldRow.safe_range_min;
      const hi = fieldRow.safe_range_max;
      if (hi <= lo) continue;

      let mono: Record<string, number> | null = null;
      try { if (fieldRow.monotonic_json) mono = JSON.parse(fieldRow.monotonic_json); } catch { /* ignore */ }

      params.push({
        fieldCode: fc,
        fieldName: fieldRow.field_name ?? fc,
        unit: fieldRow.unit ?? '',
        currentValue: curVal,
        lo,
        hi,
        monotonicJson: mono,
        shapSign: null, // 从 shap_json 填入
      });
    }

    if (params.length === 0) {
      return { ok: false, error: '当前任务没有可分析的工艺参数。增益矩阵需要工艺参数同时满足：①该任务已录入实测值；②已在「工艺组态中心」为该字段配置「安全区间（最小/最大值）」。请补齐后重试。' };
    }

    // 从 shap_json 补充 SHAP 符号（per param 字段的 shap_value 方向）；无已存预测时跳过
    if (existingPred && existingPred.shap_json) {
      try {
        const shapParsed = typeof existingPred.shap_json === 'string' ? JSON.parse(existingPred.shap_json) : existingPred.shap_json;
        const shapMap: Record<string, number> = {};
        if (Array.isArray(shapParsed.shap_values)) {
          for (const sv of shapParsed.shap_values as Array<{ feature: string; shap_value: number }>) {
            if (sv && sv.feature && typeof sv.shap_value === 'number') {
              shapMap[sv.feature] = sv.shap_value;
            }
          }
        }
        for (const p of params) {
          if (p.fieldCode in shapMap) {
            p.shapSign = shapMap[p.fieldCode] >= 0 ? 1 : -1;
          }
        }
      } catch { /* ignore SHAP parse failure */ }
    }

    // 中心差分：每个参数字段 2 次 predictEphemeral
    const gains: Record<string, Record<string, number | null>> = {};
    const unmatchedFieldCodes = new Set<string>();
    const DELTA_PCT = 0.02; // 2% of safe_range

    for (const p of params) {
      const delta = DELTA_PCT * (p.hi - p.lo);
      if (delta <= 0) continue;

      const makeCtx = (overrideVal: number) => {
        const modCtx = JSON.parse(JSON.stringify(contextPkg)) as Record<string, unknown>;
        const unmatched = applyNestedOverrides(modCtx, { [p.fieldCode]: overrideVal });
        for (const fieldCode of unmatched) unmatchedFieldCodes.add(fieldCode);
        return { modCtx, unmatched };
      };

      try {
        const plusCtx = makeCtx(p.currentValue + delta);
        const minusCtx = makeCtx(p.currentValue - delta);
        const [outPlus, outMinus] = await Promise.all([
          mlBridgeService.predictEphemeral({ task_id: taskId, context_json: plusCtx.modCtx }),
          mlBridgeService.predictEphemeral({ task_id: taskId, context_json: minusCtx.modCtx }),
        ]);

        const predsPlus = normalizePredMap(outPlus.prediction_json);
        const predsMinus = normalizePredMap(outMinus.prediction_json);

        gains[p.fieldCode] = {};
        for (const tc of targetFieldCodes) {
          const vPlus = predsPlus[tc];
          const vMinus = predsMinus[tc];
          if (typeof vPlus === 'number' && isFinite(vPlus) && typeof vMinus === 'number' && isFinite(vMinus)) {
            gains[p.fieldCode][tc] = (vPlus - vMinus) / (2 * delta);
          } else {
            gains[p.fieldCode][tc] = null;
          }
        }
      } catch {
        gains[p.fieldCode] = {};
        for (const tc of targetFieldCodes) gains[p.fieldCode][tc] = null;
      }
    }

    return {
      ok: true,
      params: params.map((p) => ({
        fieldCode: p.fieldCode,
        fieldName: p.fieldName,
        unit: p.unit,
        monotonicJson: p.monotonicJson,
        shapSign: p.shapSign,
      })),
      targets: targetFieldCodes.map((tc) => ({
        fieldCode: tc,
        fieldName: targetMeta[tc].name,
        unit: targetMeta[tc].unit,
        safeRangeMin: targetMeta[tc].safeRangeMin,
        safeRangeMax: targetMeta[tc].safeRangeMax,
      })),
      gains,
      unmatched_field_codes: Array.from(unmatchedFieldCodes),
    };
  });

  // P6-12: What-if 灵敏度面板 — 单字段 20 点响应曲线
  // 纯模型推演，不落库，标注"模型推演，非工艺指令"
  ipcMain.handle('ml:whatIfSweep', async (_event, taskId: number, sweepFieldCode: string) => {
    ctx.assertEntityAccess('task', taskId, 'execute');
    ctx.requireAuth();
    const db = getDatabase();

    const taskDetail = processRepository.getTaskDetail(taskId);
    if (!taskDetail) return { ok: false, error: '任务不存在' };
    const contextPkg = taskContextBuilder.build(taskDetail);

    // 获取字段安全范围
    const fieldRow = db.prepare(
      'SELECT safe_range_min, safe_range_max, unit, field_name FROM field_dictionary WHERE field_code = ?'
    ).get(sweepFieldCode) as { safe_range_min: number | null; safe_range_max: number | null; unit: string | null; field_name: string | null } | undefined;

    const lo = fieldRow?.safe_range_min ?? 0;
    const hi = fieldRow?.safe_range_max ?? 100;
    if (hi <= lo) return { ok: false, error: `字段 ${sweepFieldCode} 的安全范围无效（min=${lo}, max=${hi}）` };

    // 生成 20 个均匀采样点
    const N = 20;
    const sweepValues: number[] = [];
    for (let i = 0; i < N; i++) {
      sweepValues.push(lo + (hi - lo) * i / (N - 1));
    }

    // 逐点预测（ephemeral，不落库）
    type SweepPoint = { value: number; predictions: Record<string, { pred: number; q10: number | null; q90: number | null; is_ood: boolean }> };
    const results: SweepPoint[] = [];
    const unmatchedFieldCodes = new Set<string>();

    for (const sv of sweepValues) {
      const modCtx = JSON.parse(JSON.stringify(contextPkg)) as Record<string, unknown>;
      for (const fc of applyNestedOverrides(modCtx, { [sweepFieldCode]: sv })) unmatchedFieldCodes.add(fc);

      try {
        const out = await mlBridgeService.predictEphemeral({ task_id: taskId, context_json: modCtx });
        const isOod = out.ood_status === 'out_of_dist';
        let rawPreds: Record<string, unknown> = {};
        try { const parsed = JSON.parse(out.prediction_json); rawPreds = parsed.predictions ?? parsed ?? {}; } catch { /* keep empty */ }
        const entry: Record<string, { pred: number; q10: number | null; q90: number | null; is_ood: boolean }> = {};
        for (const [target, p] of Object.entries(rawPreds)) {
          const pObj = p as Record<string, unknown>;
          entry[target] = {
            pred: typeof pObj['value'] === 'number' ? pObj['value'] : 0,
            q10: typeof pObj['q10'] === 'number' ? pObj['q10'] : null,
            q90: typeof pObj['q90'] === 'number' ? pObj['q90'] : null,
            is_ood: isOod,
          };
        }
        results.push({ value: sv, predictions: entry });
      } catch {
        results.push({ value: sv, predictions: {} });
      }
    }

    // #25②：所有采样点均无任何预测目标 → 升级为精准诊断（区分未训练 / 本任务无目标字段），
    // 取代前端笼统「无预测目标，请先训练模型」的误导文案。
    if (!results.some((pt) => Object.keys(pt.predictions).length > 0)) {
      return { ok: false, error: await diagnoseEmptyTargets(taskId) };
    }

    return {
      ok: true,
      sweepField: sweepFieldCode,
      fieldName: fieldRow?.field_name ?? sweepFieldCode,
      unit: fieldRow?.unit ?? '',
      range: [lo, hi],
      results,
      unmatched_field_codes: Array.from(unmatchedFieldCodes),
    };
  });

  // P6-12: What-if 单点预测 — 多字段联动模式（显示数值卡）
  ipcMain.handle('ml:whatIfPoint', async (_event, taskId: number, overrideValues: Record<string, number>) => {
    ctx.assertEntityAccess('task', taskId, 'execute');
    ctx.requireAuth();
    const taskDetail = processRepository.getTaskDetail(taskId);
    if (!taskDetail) return { ok: false, error: '任务不存在' };
    const contextPkg = taskContextBuilder.build(taskDetail);

    const modCtx = JSON.parse(JSON.stringify(contextPkg)) as Record<string, unknown>;
    const unmatchedFieldCodes = applyNestedOverrides(modCtx, overrideValues);

    try {
      const out = await mlBridgeService.predictEphemeral({ task_id: taskId, context_json: modCtx });
      const isOod = out.ood_status === 'out_of_dist';
      let rawPreds: Record<string, unknown> = {};
      try { const parsed = JSON.parse(out.prediction_json); rawPreds = parsed.predictions ?? parsed ?? {}; } catch { /* keep empty */ }
      // 构造 per-target predictions 供前端数值卡
      const predictions: Record<string, { value: number; q10: number | null; q90: number | null }> = {};
      const oodFlags: Record<string, boolean> = {};
      for (const [target, p] of Object.entries(rawPreds)) {
        const pObj = p as Record<string, unknown>;
        predictions[target] = {
          value: typeof pObj['value'] === 'number' ? pObj['value'] : 0,
          q10: typeof pObj['q10'] === 'number' ? pObj['q10'] : null,
          q90: typeof pObj['q90'] === 'number' ? pObj['q90'] : null,
        };
        oodFlags[target] = isOod;
      }
      // #25②：模型未产出任何预测目标 → 升级为精准诊断（取代「无预测结果，请先训练模型」误导文案）。
      if (Object.keys(predictions).length === 0) {
        return { ok: false, error: await diagnoseEmptyTargets(taskId) };
      }
      return { ok: true, predictions, ood_flags: oodFlags, unmatched_field_codes: unmatchedFieldCodes };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : '预测失败';
      return { ok: false, error: msg };
    }
  });

  // ── G2 化验偏差滚动校正（EWMA）─────────────────────────────────────────────

  /** 读取当前 EWMA 偏差状态 + 守卫检查结果 */
  ipcMain.handle('ml:getBiasState', (_event) => {
    try {
      const entries = biasCorrectionService.getBiasState();
      const guards = biasCorrectionService.checkGuards();
      return { ok: true, entries, guards };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : '读取偏差状态失败';
      return { ok: false, error: msg };
    }
  });

  /** 手动清零偏差状态（管理员操作，重训后自动调用） */
  ipcMain.handle('ml:clearBiasState', (_event) => {
    try {
      biasCorrectionService.clearBiasForTargets();
      return { ok: true };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : '清零偏差状态失败';
      return { ok: false, error: msg };
    }
  });
}
