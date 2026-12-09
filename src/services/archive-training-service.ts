import { analysisEnrichmentService } from './analysis-enrichment-service';
/**
 * V6.8 S3-2（S3-b）：从已归档 / 已完成任务训练——由 `ml:trainFromArchived` 的 IPC 处理函数抽出的服务。
 *
 * 抽取是**纯移动**：训练主体（取样本 → 去重 → 按工艺分组 → 开训练闸 → 入池 → 等训练真实结果 → 写收据）
 * 一字未改，IPC 变成薄壳（来源校验 / 许可证 / capability / 限流仍在 `ipc/ml.ts`）。抽出的目的是让数据引擎
 * 编排器日后能在主进程内以系统身份调用同一条训练链，而不是复制 400 行。
 * 现有守这条链的测试（J28 / J29 / M2 / Z1 验证口径）按「读 ml.ts + 本文件」继续守同一批断言。
 *
 * ⚠ 本文件直接取 `ipc/ml-training` 的按工艺验证口径与单调约束（与 IPC 共享同一份进程内配置，不能复制一份）。
 */
import { makeLogger } from '../main/logger';
import { WINDOW_FEATURE_SCHEMA_VERSION, WINDOW_FEATURE_SCHEMA_CURRENT_HASH } from '../shared/ml/window-feature-schema';
import { openGatedTrainingRun, finishTrainingRun, isTrainingAdmissionBlocked, assessableEntitiesForFeatureKeys, datasetValidationReceipt,
  mergeTrainingDataOrigins, importReceiptIdsForTask, registrableMetrics,
} from './formal-training-run-service';
import { sampleTimeForTask, effectiveValidationForSamples } from './ml-validation-policy';
import { mlBridgeService } from './ml-bridge-service';
import { taskRepository } from '../repositories/task-repository';
import { cycleRepository } from '../repositories/cycle-repository';
import { recommendationRepository } from '../repositories/recommendation-repository';
import { getDatabase } from '../main/database';
import { biasCorrectionService } from './bias-correction-service';
import { reconciliationService } from './reconciliation-service';
import { rebuildMlPoolFromSqlite, recordTrainingSnapshot } from './ml-lineage-invalidation-service';
import { buildMonotonicMap, getConfiguredMlValidation } from '../main/ipc/ml-training';
import { isTaskExcludedFromTrainingByBatchAmbiguity } from './task-batch-alignment-service';
import { isScaleupDeductionTask } from '../shared/scaleup-deduction-exclusion';

const log = makeLogger('Service/ArchiveTraining');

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

export interface ArchiveTrainingParams {
  /** 哨兵弹窗勾选排除的任务 id（非整数项被忽略）。 */
  excludeTaskIds?: unknown;
  /** V6.1 M6：FORMAL 过质量准入；RESEARCH 为研发 / 实验训练。 */
  purpose: 'FORMAL' | 'RESEARCH';
  /** 训练收据的发起人（IPC 取会话身份；系统身份由编排器在执行上下文内给出）。 */
  actor: { name: string; userId?: number | null };
}

export async function trainFromArchivedTasks(params: ArchiveTrainingParams) {
  const trainingPurpose = params.purpose;
  const excludeTaskIds = params.excludeTaskIds;
  // #18/#25 P4b：每条样本随附其工艺归属 + 自身特征/标签列，供按工艺分组各自派生 schema。
  // sample 本身保持洁净（仅 features+labels+_meta），工艺路由经 setSchema/train 的 process_code 透传。
  const DEFAULT_PC = 'needle_coke';
  type BuiltSample = { sample: Record<string, unknown>; pc: string; featKeys: string[]; labelKeys: string[] };
  const built: BuiltSample[] = [];
  let balanceDowngradedCount = 0;

  // 方案 A 解耦：归档路径与"活跃已完成任务"路径共用同一样本装配器，
  // 保证 features/labels/dq/周期相位/权重 特征契约逐字一致（杜绝两路径漂移）。
  const buildSampleFromContext = async (
    fc: { features?: unknown; labels?: unknown; dq_flag_count?: unknown },
    taskId: number,
    taskType: string,
    processCode: string | null | undefined,
  ): Promise<BuiltSample | null> => {
    const features = (fc.features && typeof fc.features === 'object') ? fc.features as Record<string, number> : {};
    const labels = (fc.labels && typeof fc.labels === 'object') ? fc.labels as Record<string, number> : {};
    // 必须同时有特征与标签才是有效训练样本
    if (Object.keys(features).length === 0 || Object.keys(labels).length === 0) return null;
    // V6.8 S3-3（R22 / R28）：批次对齐有歧义（多个候选 / 原料批号冲突等）的任务，样本归属不明，不进训练；
    // 任务本身照常用于分析。后来对齐成功（LINKED）即自动解除。
    if (isTaskExcludedFromTrainingByBatchAmbiguity(getDatabase(), taskId)) return null;
    // V6.8 S4-2a（§3.6）：放大推演任务的数值是起始规模基准值贴着目标级字段名，一律不进训练（归档快照与现场构建两路共用本装配器）。
    if (isScaleupDeductionTask(getDatabase(), taskId)) return null;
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
      let graphDowngrade = false;
      if (trainingPurpose === 'FORMAL') {
        await analysisEnrichmentService.ensure(taskId);
        const result = analysisEnrichmentService.getReadyEnrichments(taskId).find(r=>r.kind==='material_balance')?.payload as
          {contract?:string; precision_basis?:string; conclusion?:string} | undefined;
        graphDowngrade = result?.contract === 'graph_balance_result.v1' && result.precision_basis === 'DECLARED'
          && (result.conclusion === 'INSTRUMENT_SUSPECT' || result.conclusion === 'PROCESS_IMBALANCE');
      }
      if (!balance.eligible_for_a || graphDowngrade) {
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
      const b = await buildSampleFromContext(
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
      const b = await buildSampleFromContext(fc, lt.id, lt.task_type, lt.process_code);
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
  const actor = params.actor;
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
}
