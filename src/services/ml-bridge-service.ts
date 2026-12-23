import { net } from 'electron';
import { isDeepStrictEqual } from 'node:util';
import { constraintCompilerService } from './constraint-compiler-service';
import { constraintSetSha256, type ConstraintSet } from '../shared/contracts/constraint-set';
import { classifyWindowFeatureKey } from '../shared/ml/window-feature-schema';
import { processRepository } from '../repositories/process-repository';
import { resolveActiveQualifiedModel } from './ml-model-eligibility';
import { getActiveMode, isProductionMode, classifyTrainingEvidence } from './runtime-mode-service';
import { getDatabase } from '../main/database';
import { DATA_ENGINE_USER_ID, DATA_ENGINE_DISPLAY_NAME } from '../main/data-engine-identity';
import { predictionObservationService, parsePredictionTargets } from './prediction-observation-service';
import { isEngineAdmittedOrigin, ShadowPredictionRefusedError } from './ml-engine-contract';
import { predictionContextForTask } from './ml-task-feature-context';
import { readTrainingConfig, trainingConfigRequest, trainingValidationForSamples, TrainingConfigError, type TrainingConfig } from './ml-training-config';

// 端口 17765：避开 Windows 动态/Hyper-V 保留端口段（6944–8380 等会令 bind 报 WinError 10013），
// 落在 8381–41702 的空闲区间。与 bootstrap.ts 注入的 ML_PORT、server.py 默认值保持一致。
const ML_SERVICE_URL = 'http://localhost:17765';
const ML_SERVICE_TIMEOUT = 120000;
const ML_STATUS_REQUEST_TIMEOUT_MS = 5000;
// 完整预热会导入 pandas/xgboost/shap/sklearn；当前 Windows 共享盘全冷实测约 149 秒。
// 仅状态探测使用 240 秒总预算以覆盖低速磁盘/高 CPU，业务调用的既有严格超时不随之放宽。
const ML_COLD_START_BUDGET_MS = 240000;

export type MLServiceState = 'alive' | 'warming' | 'ready' | 'degraded' | 'failed';

/** 工件完整性/自愈的结构化原因（R33）。侧车在 `/health` 里给出，供 UI 说人话而不是只报连接错。 */
export interface MLArtifactIntegrity {
  code: string;
  rel_path: string;
  /** false = 属于反序列化面或模型元数据，按 fail-closed 拒绝加载，不会自愈。 */
  recoverable: boolean;
}
export interface MLArtifactRecovery {
  code: string;
  rel_path: string;
  integrity_code: string;
  quarantined_to?: string;
  /** 已是人话，可直接展示。自愈后样本数会归零，需由主进程重新推送。 */
  message: string;
}

export interface MLHealthStatus {
  // R33：`failed` 态下侧车返回 'error'。此前这里写死 'ok'，是个**假类型**——
  // 编译期看着不可能出现的分支，运行时一直可能出现。'degraded' 仍返回 'ok'，
  // 因为它是设计内的可用形态（公式降级），改成非 ok 会被 healthAvailable 判成
  // 不可用并触发探针三连失败后的强杀重启。
  status: 'ok' | 'error';
  version?: string;
  service_state: MLServiceState;
  readiness_code: string;
  readiness_message: string;
  retryable: boolean;
  ml_available: boolean | null;
  model_loaded: boolean;
  sample_count?: number;
  /** 工件完整性校验未通过且不可自愈时出现（pickle / model_meta.json）。 */
  artifact_integrity?: MLArtifactIntegrity;
  /** 数据池缓存被隔离并重签后出现——服务可用，但样本数暂为 0。 */
  artifact_recovery?: MLArtifactRecovery;
}

export interface MLTrainStatus {
  status: string;
  progress: number;
  message: string;
  sample_count: number;
  model_loaded: boolean;
  targets: string[];
  feature_count: number;
  metrics: Record<string, unknown>;
  ml_available: boolean | null;
  service_state: MLServiceState;
  readiness_code: string;
  readiness_message: string;
  retryable: boolean;
  training_code: string;
}

/**
 * Q1 隔离在线矩阵仅允许在测试进程中改写 ML 服务地址。生产与常规开发进程
 * 始终保持 17765，避免把测试训练或 clear_data 误发到常驻服务。
 */
function resolveMlServiceUrl(): string {
  const testOverride = process.env.NODE_ENV === 'test'
    ? process.env.COGNIPLANT_TEST_ML_SERVICE_URL?.trim()
    : '';
  if (!testOverride) return ML_SERVICE_URL;
  try {
    const parsed = new URL(testOverride);
    if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname) || parsed.pathname !== '/') {
      throw new Error('地址必须是本机 HTTP 根地址');
    }
    return parsed.toString().replace(/\/$/, '');
  } catch (error) {
    throw new Error(`无效的 COGNIPLANT_TEST_ML_SERVICE_URL：${error instanceof Error ? error.message : String(error)}`);
  }
}

interface MLPredictionOutput {
  prediction_json: string;
  shap_json: string | null;
  anomaly_flags_json: string | null;
  model_version: string | null;
  /**
   * V6.8 H10：侧车实际用来出这份预测的模型版本（training_run_id）。主进程请求了指定版本时据此核对
   * 「服务的版本 = 请求的版本」；旧侧车不回传即视为不一致、拒用 ML（打包前须重冻侧车）。
   */
  served_training_run_id?: string | null;
  /** P2-T1 OOD 检测结果（顶层暴露，无需解析 prediction_json）*/
  ood_status?: 'in_dist' | 'near_boundary' | 'out_of_dist' | 'unknown';
  ood_score?: number | null;
  /** P2-T2 综合可信度评分（0-1），综合 OOD + 区间宽度 + SHAP 集中度（3 维兼容） */
  confidence_score?: number | null;
  /** ADV-1: 5 维 TrustScore 加权几何平均（0-1） */
  trust_score?: number | null;
  /** ADV-1: TrustScore 各维度明细 {d1_ood, d2_interval, d3_shap, d4_training_domain, d5_sample_support} */
  trust_score_breakdown?: Record<string, number> | null;
  /** G4: 偶然不确定性（数据噪声，0-1，分位数区间宽度估计）*/
  aleatoric_uncertainty?: number | null;
  /** G4: 认知不确定性（模型知识缺口，0-1，OOD 偏离度估计）*/
  epistemic_uncertainty?: number | null;
  /**
   * V6.1 M9：Python 侧特征契约漂移阻断标记。true = 本次没有任何可用预测，
   * `prediction_json.predictions` 恒为空数组、`source='blocked'`。
   * ⚠ 这条标记必须在本服务边界就地转成异常——空 predictions 在下游
   * `ruleEngineService.checkMLOutput` 里会走成「零违规 = 全部通过」，
   * 于是 Python 侧的硬阻断跨进程后变成「ML 通过」，正是 M9 要禁的换路静默出数。
   */
  blocked?: boolean;
  /** H2：灰箱组合策略阻断码，与 M9 特征契约阻断分开。 */
  blocked_code?: string;
  /** 阻断原因（人语），随 blocked 一起返回。 */
  error?: string;
  /** H2：基线/残差/ODD 组合收据。 */
  hybrid_evidence?: Record<string, unknown> | null;
  /** V6.1 M9：特征契约对齐证据（schema_match/degraded/missing_window_features…）。 */
  feature_alignment?: Record<string, unknown> | null;
  /** H5：自适应不确定性四档决策及其证据。 */
  uncertainty_decision?: 'PREDICT' | 'DEGRADED' | 'CHECK_ONLY' | 'ABSTAIN';
  uncertainty?: Record<string, unknown> | null;
  abstain_reasons?: string[];
  supplement_evidence?: string[];
  abstained?: boolean;
  applicability_domain?: Record<string, unknown> | null;
  /** GX-6：模型实际命中特征数；即使 H5 拒答也必须随异常保留，供上层披露证据缺口。 */
  input_coverage?: Record<string, unknown> | null;
}

/**
 * V6.1 M9：ML 侧判定「模型工件的特征契约与运行时不一致」时抛出。
 * 与「ML 服务不可用」区分开——后者是环境问题可重试，本错误是**证据不可用**，
 * 必须 fail-closed 阻断决策，不得回退公式预测、也不得当成空预测继续。
 */
export class MlFeatureContractBlockedError extends Error {
  readonly code = 'ML_FEATURE_SCHEMA_DRIFT';
  readonly featureAlignment: Record<string, unknown> | null;
  constructor(message: string, featureAlignment: Record<string, unknown> | null) {
    super(message);
    this.name = 'MlFeatureContractBlockedError';
    this.featureAlignment = featureAlignment;
  }
}

/** 判定任意异常是否为特征契约阻断（跨模块边界不依赖 instanceof，避免多份类实例问题）。 */
export function isMlFeatureContractBlocked(error: unknown): boolean {
  return !!error && typeof error === 'object'
    && (error as { code?: string }).code === 'ML_FEATURE_SCHEMA_DRIFT';
}

/**
 * V6.8 S3-c（复核阻断 A）：注册表里的「上岗」只是一个指针，正式预测必须用**上岗模型自己的权重**。
 * H10 起侧车按 training_run_id 保留并加载多个版本，正式预测显式请求上岗版本；本错误表示「上岗版本在侧车
 * 不可加载 / 版本不存在 / 工件被篡改 / 服务的不是请求的版本」——此时必须拒用 ML，走与「无已上岗模型」
 * 相同的降级路径（分析照常、R17 披露），绝不回退到别的版本（比如最近一次训练的候选）出预测。
 */
export class MlLoadedModelMismatchError extends Error {
  readonly code = 'ML_LOADED_MODEL_MISMATCH';
  constructor(message = '侧车无法加载已上岗版本的模型') {
    super(message);
    this.name = 'MlLoadedModelMismatchError';
  }
}
export function isMlLoadedModelMismatch(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { code?: string }).code === 'ML_LOADED_MODEL_MISMATCH';
}

/** H5 ABSTAIN must not be persisted as an apparently successful empty prediction. */
export class MlPredictionAbstainedError extends Error {
  readonly code = 'ML_UQ_ABSTAIN';
  readonly reasonCodes: string[];
  readonly supplementEvidence: string[];
  readonly inputCoverage: Record<string, unknown> | null;
  constructor(output: MLPredictionOutput) {
    super(`H5 自适应不确定性拒答：${(output.abstain_reasons || []).join('、') || '证据不足'}`);
    this.name = 'MlPredictionAbstainedError';
    this.reasonCodes = [...(output.abstain_reasons || [])];
    this.supplementEvidence = [...(output.supplement_evidence || [])];
    this.inputCoverage = output.input_coverage && typeof output.input_coverage === 'object'
      ? { ...output.input_coverage }
      : null;
  }
}

/**
 * 把拒答错误里**本来就有**的诊断摊开成人话：缺了哪些特征、侧车说该补什么。
 *
 * 这些字段（`supplement_evidence` / `input_coverage.filled_cols`）一直挂在
 * `MlPredictionAbstainedError` 上，只是从来没人读——于是界面只剩一句
 * 「H5 自适应不确定性拒答：FEATURES_MISSING、…」，看的人无从下手。
 *
 * 特别地：缺失特征**全是 `__std` 结尾**时，说明这个任务的窗统计是按 v97 之前的口径写的
 * （那次迁移只加列、不回填存量，是既定决策）。这种任务重试多少次都不会变好，
 * 唯一的出路是用同一生产批次重新建任务——必须直说，不能让人对着 API Key 排查。
 */
export function describeMlAbstain(error: unknown): string {
  const e = error as { supplementEvidence?: string[]; inputCoverage?: Record<string, unknown> | null };
  const parts: string[] = [];
  const cov = e && e.inputCoverage ? e.inputCoverage : null;
  const filled = cov && Array.isArray(cov.filled_cols) ? (cov.filled_cols as unknown[]).map(String) : [];
  const covered = cov && typeof cov.covered === 'number' ? cov.covered : null;
  const total = cov && typeof cov.total === 'number' ? cov.total : null;
  if (covered != null && total != null) {
    parts.push(`命中训练特征 ${covered}/${total}`);
  }
  if (filled.length) {
    const shown = filled.slice(0, 8).join('、');
    parts.push(`缺失并被中位数填充的有 ${filled.length} 列：${shown}${filled.length > 8 ? ' 等' : ''}`);
    if (filled.every(c => c.endsWith('__std'))) {
      parts.push('这些全是窗口标准差列——本任务的窗统计按 v97 之前的口径写入，'
        + '该迁移只加列不回填存量，所以重试不会改变结果。'
        + '请用同一生产批次**重新创建分析任务**（新任务会按新口径落窗统计）');
    }
  }
  const supp = e && Array.isArray(e.supplementEvidence) ? e.supplementEvidence : [];
  if (supp.length) parts.push(`需要补充的证据：${supp.slice(0, 6).join('、')}`);
  return parts.length ? `。${parts.join('；')}` : '';
}

export function isMlPredictionAbstained(error: unknown): boolean {
  return !!error && typeof error === 'object'
    && (error as { code?: string }).code === 'ML_UQ_ABSTAIN';
}

export interface ReconciliationEnginePayload {
  constraints: number[][];
  c: number[];
  y: number[];
  sigma: number[];
  measured_mask: boolean[];
  alpha?: number;
  labels: string[];
}

export interface ReconciliationEngineResult {
  status: 'PASSED' | 'PASSED_AFTER_ELIMINATION' | 'FAILED' | 'UNOBSERVABLE' | 'ILL_CONDITIONED' | 'NO_REDUNDANCY';
  reason?: string;
  x_hat?: number[];
  adjustments?: Array<number | null>;
  z_scores?: Array<number | null>;
  chi2?: { obs: number; critical: number; df: number; alpha: number } | null;
  eliminated: Array<{ label: string; z: number; step: number }>;
  u_hat?: number[];
  localization_capable?: boolean;
}

export interface ExcelTrainingConfig {
  feature_cols: string[];
  label_cols: string[];
  config_revision: number;
  model_type: string;
}

type ExcelTrainingOutcome = {
  status: 'training' | 'done' | 'failed' | 'unknown';
  process_code: string;
  training_run_id: string;
  metrics?: Record<string, unknown>;
  message: string;
};

/** Q209: the archived generation, not the process-wide most recent status. */
interface ArchivedTrainingReceipt {
  process_code: string;
  training_run_id: string;
  version_id: number;
  sample_count: number;
  target_count: number;
  validation_mode: string;
  model_generation: { contract_version: number; generation_id: string; process_code: string;
    schema_revision: number; schema_hash: string };
  metrics: Record<string, Record<string, unknown>>;
  interval_calibration: Record<string, Record<string, unknown>>;
  artifacts: { snapshot_path: string; model_meta: string; scaler: string; models: string[] };
}

function isArchivedTrainingReceipt(value: unknown, processCode: string, run: string): value is ArchivedTrainingReceipt {
  const record = (item: unknown): item is Record<string, unknown> =>
    !!item && typeof item === 'object' && !Array.isArray(item);
  const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
  const present = (path: unknown) => typeof path === 'string' && !!path && path.trim() === path;
  if (!record(value) || value.process_code !== processCode || value.training_run_id !== run ||
      !positive(value.version_id) || !positive(value.sample_count) || !positive(value.target_count)) return false;
  const {model_generation: identity, validation_mode: mode, metrics, interval_calibration: intervals, artifacts} = value;
  if (!record(identity) || identity.contract_version !== 2 || identity.generation_id !== run ||
      identity.process_code !== processCode || typeof identity.schema_hash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(identity.schema_hash) || typeof identity.schema_revision !== 'number' ||
      !Number.isSafeInteger(identity.schema_revision) || identity.schema_revision < 0) return false;
  if (!record(artifacts) || !present(artifacts.snapshot_path) || !present(artifacts.model_meta) ||
      !present(artifacts.scaler) || !Array.isArray(artifacts.models) ||
      artifacts.models.length !== value.target_count || !artifacts.models.every(present)) return false;
  if (typeof mode !== 'string' || !['random_kfold','group_batch','time_rolling','time_rolling_batch'].includes(mode) ||
      !record(metrics) || !record(intervals) || Object.keys(metrics).length !== value.target_count ||
      Object.keys(intervals).length !== value.target_count) return false;
  return Object.entries(metrics).every(([key, metric]) => {
    const interval = intervals[key];
    if (!record(interval) || typeof interval.calibration_n !== 'number' || !Number.isSafeInteger(interval.calibration_n)
        || interval.calibration_n < 0 || typeof interval.evaluation_n !== 'number'
        || !Number.isSafeInteger(interval.evaluation_n) || interval.evaluation_n < 0) return false;
    const coverage = interval.empirical_coverage;
    if (interval.calibrated === true) {
      if (interval.status !== 'available' || typeof coverage !== 'number' || !Number.isFinite(coverage) ||
          coverage < 0 || coverage > 1) return false;
    } else if (interval.calibrated !== false || interval.status !== 'unavailable' || coverage !== null) return false;
    return !!key && key.trim() === key && !['status','version','__proto__'].includes(key)
      && Object.prototype.hasOwnProperty.call(intervals, key) && record(metric)
      && metric.validation_mode === mode && interval.split_mode === mode
      && (metric.r2 === null || (typeof metric.r2 === 'number' && Number.isFinite(metric.r2)));
  });
}

export class MLBridgeService {
  private trainingSubmissions = 0;
  private lifecycleBusy = false;

  /** 发起写请求和手动启停不交叉；真正训练中的作业仍由侧车清点。 */
  private async submitTraining<T>(operation: () => Promise<T>): Promise<T> {
    if (this.lifecycleBusy) throw new Error('ML 服务正在启停，请稍后训练。');
    this.trainingSubmissions++;
    try { return await operation(); } finally { this.trainingSubmissions--; }
  }

  async withManualLifecycle<T>(operation: () => Promise<T>): Promise<T> {
    if (this.lifecycleBusy || this.trainingSubmissions) {
      throw Object.assign(new Error('ML 服务正在启停或接收训练请求，请稍后再试。'), { code: 'ML_LIFECYCLE_BUSY' });
    }
    this.lifecycleBusy = true;
    try { return await operation(); } finally { this.lifecycleBusy = false; }
  }

  async assertNoActiveTraining(): Promise<void> {
    let result: { ok?: boolean; active?: boolean };
    try { result = await this.callMLService('/training_activity', {}, 3000); }
    catch {
      throw Object.assign(new Error('无法确认侧车是否正在训练，本次未中断服务。'), { code: 'ML_TRAINING_STATE_UNKNOWN' });
    }
    if (result?.ok !== true || typeof result.active !== 'boolean') {
      throw Object.assign(new Error('无法确认侧车是否正在训练，本次未中断服务。'), { code: 'ML_TRAINING_STATE_UNKNOWN' });
    }
    if (result.active) {
      throw Object.assign(new Error('仍有训练进行中，请等待该训练结束后重试。'), { code: 'ML_TRAINING_ACTIVE' });
    }
  }
  private readonly serviceUrl = resolveMlServiceUrl();
  private healthChecked = false;
  private healthAvailable = false;
  private healthStatus: MLHealthStatus | null = null;
  private healthCheckTime = 0;
  private readonly HEALTH_CACHE_MS = 30000; // 30秒缓存
  private authToken = ''; // ML 服务本地鉴权 token（由主进程注入）

  /**
   * 由主进程 startMlService() 调用，每次进程启动/重启时更新 token。
   * token 更新后使健康检查缓存失效，确保下次重新验证连通性。
   */
  setAuthToken(token: string): void {
    this.authToken = token;
    this.healthChecked = false;
    this.healthStatus = null;
  }

  /**
   * 中优先级3.2：快速健康检查（带缓存）
   * 避免每次调用都重复检查
   */
  async getHealthStatus(forceRefresh = false): Promise<MLHealthStatus> {
    const now = Date.now();
    if (!forceRefresh && this.healthChecked && this.healthStatus && (now - this.healthCheckTime) < this.HEALTH_CACHE_MS) {
      return this.healthStatus;
    }
    try {
      const status = await this.callMLService<MLHealthStatus>('/health', {}, 3000);
      // alive/warming 只代表进程可查询，尚不能承接预测等业务调用；业务路径 fail-fast，
      // UI 则通过 getHealthStatus()/IPC 的 state 明确展示“初始化中”。
      this.healthAvailable = status.status === 'ok'
        && (!status.service_state || status.service_state === 'ready' || status.service_state === 'degraded');
      this.healthStatus = status;
      return status;
    } catch (error) {
      this.healthAvailable = false;
      this.healthStatus = null;
      throw error;
    } finally {
      this.healthChecked = true;
      this.healthCheckTime = now;
    }
  }

  async isHealthy(): Promise<boolean> {
    try {
      await this.getHealthStatus();
      return this.healthAvailable;
    } catch {
      return false;
    }
  }

  /**
   * V6.7 J48：**按工艺**等侧车那束引擎预热完成。
   *
   * 侧车是「一个工艺一束引擎，惰性创建、模型异步加载」（server.py `_bundle_for`）。
   * 而 `isHealthy()` 问的是 `/health` 不带 process_code —— 那是**默认工艺**（needle_coke）
   * 那一束。首客的工艺第一次提交分析时：默认束早就 ready，任务工艺那束还在 `warming`，
   * 于是健康检查说"健康"，`/predict` 打到冷引擎，`predict_with_model` 因模型未加载返回 None，
   * 侧车回退公式并 `ABSTAIN` ⇒ 主进程当成"模型拒答"硬失败，任务直接 `analysis_failed`，
   * 而给用户的排查提示是"确认已配置大模型 / API Key / 余额"——与真因毫无关系。
   *
   * 侧车自己在这个状态下明说 `retryable: true`，所以正确处置是**等它热起来**，
   * 而不是把预热当不可用。等不到才报错，且报的是预热超时这件事本身。
   */
  private async awaitProcessEngineReady(processCode: string | null | undefined, timeoutMs = 120000): Promise<MLHealthStatus | null> {
    if (!processCode) return null;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      let last: MLHealthStatus;
      try {
        last = await this.callMLService<MLHealthStatus>('/health', { process_code: processCode }, 5000);
      } catch (error) {
        if (Date.now() >= deadline) throw error;
        await new Promise(resolve => setTimeout(resolve, 2000));
        continue;
      }
      // 判据取「侧车自己说没就绪」，而不是「侧车拿不出就绪证明」：进程级 isHealthy() 已经把
      // 连不上那一类挡在前面，这里只处理**这一束引擎还在热**这件事。反过来写（要求正面证明
      // service_state==='ready'）会把任何不报该字段的应答一律判成不可用——旧版侧车与测试桩
      // 都会被误杀（TC61-WINFEAT-013 当场红过一次）。
      const state = last.service_state;
      const warming = state === 'warming' || state === 'alive' || last.readiness_code === 'ML_WARMING';
      if (!warming) return last;
      if (last.retryable === false) {
        throw new Error(`工艺 ${processCode} 的 ML 引擎不可用：${last.readiness_message || last.readiness_code || state}`);
      }
      if (Date.now() >= deadline) {
        throw new Error(`工艺 ${processCode} 的 ML 引擎预热超时（${last.readiness_code || state}）：${last.readiness_message || '仍在初始化模型'}`);
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }

  /**
   * V6.1 M9：把 Python 侧的结构化阻断在进程边界就地转成异常。
   *
   * 不这么做的后果（本轮实测确认）：阻断响应的 `predictions` 是空数组，
   * `ruleEngineService.checkMLOutput` 的守卫是 `!predictions`（空数组为真值），
   * 于是循环零次、`passed=true`、summary「全部通过」——一次特征契约硬阻断
   * 在决策链上表现为「ML 通过、零违规」，继续外发。
   */
  private assertFeatureContractNotBlocked(output: MLPredictionOutput | null | undefined): void {
    if (!output || output.blocked !== true) return;
    if (output.blocked_code === 'HYBRID_COMPOSITION_BLOCKED') {
      throw new Error(output.error || 'H2 灰箱组合已阻断，未产生可用预测');
    }
    const alignment = (output.feature_alignment && typeof output.feature_alignment === 'object')
      ? output.feature_alignment as Record<string, unknown>
      : null;
    throw new MlFeatureContractBlockedError(
      output.error || '模型特征契约与运行时不一致，已阻断预测',
      alignment,
    );
  }

  private assertPredictionNotAbstained(output: MLPredictionOutput | null | undefined): void {
    if (!output) return;
    if (output.abstained === true || output.uncertainty_decision === 'ABSTAIN') {
      throw new MlPredictionAbstainedError(output);
    }
  }

  /**
   * V6.7 J48：公式回退（`source='formula'`）不是"模型拒答"，是**这个工艺没有可用模型**。
   * 两者在界面上必须分得开：前者要去训练/等预热，后者要去补证据。
   */
  private assertModelBackedPrediction(output: MLPredictionOutput | null | undefined, processCode: string | null | undefined): void {
    if (!output || !output.prediction_json) return;
    let parsed: { source?: unknown; no_model_note?: unknown } | null = null;
    try { parsed = JSON.parse(output.prediction_json) as { source?: unknown; no_model_note?: unknown }; }
    catch { return; }
    if (parsed && parsed.source === 'formula') {
      const note = typeof parsed.no_model_note === 'string' && parsed.no_model_note
        ? parsed.no_model_note : '当前工艺无训练模型';
      throw new Error(`工艺 ${processCode || '未知'} 没有可用的训练模型，本次是公式估算而非模型预测：${note}`);
    }
  }

  async predict(context: { task_id: number; context_json: Record<string, unknown> }): Promise<MLPredictionOutput> {
    // 中优先级3.2：先快速检查健康
    this.assertProcessCodeForPredict(context.task_id, 'predict');
    const processCode = this.processCodeForTask(context.task_id);
    if (processCode) this.assertProductionModelEligible(processCode, 'predict');
    const healthy = await this.isHealthy();
    if (!healthy) {
      throw new Error('ML 服务不可用（健康检查失败）');
    }
    // J48：进程健康 ≠ 本工艺那束引擎已就绪，必须按工艺再等一次。
    await this.awaitProcessEngineReady(processCode);

    const payload: Record<string, unknown> = {
      task_id: context.task_id,
      task_context: predictionContextForTask(getDatabase(), context.task_id, context.context_json, processCode),
      // #18/#25 P4：按任务所属工艺路由到对应工艺模型（缺省→默认工艺 needle_coke）
      process_code: processCode,
    };

    // H10：生产模式显式请求上岗版本；不是上岗版本的权重一律不出预测（开发 / 演示模式不带版本，行为不变）。
    const modelRunId = await this.assertLoadedModelIsActive(processCode);
    if (modelRunId) payload.training_run_id = modelRunId;
    const output = await this.callVersionedPredict(payload, modelRunId, processCode);
    // V6.1 M9：契约漂移阻断必须在落库之前抛出——否则这条空预测会覆盖任务已保存的
    // 有效基线预测，等于用「什么都没算出来」抹掉上一次真实结果。
    this.assertFeatureContractNotBlocked(output);
    this.assertModelBackedPrediction(output, processCode);
    this.assertPredictionNotAbstained(output);

    processRepository.saveMLPrediction(context.task_id, {
      task_id: context.task_id,
      prediction_json: output.prediction_json,
      shap_json: output.shap_json ?? null,
      anomaly_flags_json: output.anomaly_flags_json ?? null,
      model_version: output.model_version ?? null,
    });

    return output;
  }

  /** V6 I1: local, stateless linear WLS reconciliation.  No task context or DB is sent to Python. */
  async reconcile(payload: ReconciliationEnginePayload): Promise<ReconciliationEngineResult> {
    const healthy = await this.isHealthy();
    if (!healthy) throw new Error('ML 服务不可用（健康检查失败）');
    return this.callMLService<ReconciliationEngineResult>('/reconcile', payload as unknown as Record<string, unknown>, 30000);
  }

  /**
   * 临时预测（不落库），供反事实复算和未上岗的研发/演示模型参考使用。
   * **绝不调用 saveMLPrediction**，避免把非生产参考覆盖进任务的生产预测缓存。
   * 健康检查失败时抛错，由调用方记录未使用并继续可选 ML 之外的分析链。
   */
  async predictEphemeral(context: { task_id: number; context_json: Record<string, unknown> },
    expected?: {processCode:string;trainingRunId:string;confirm():void}): Promise<MLPredictionOutput> {
    this.assertProcessCodeForPredict(context.task_id, 'predictEphemeral');
    const processCode = this.processCodeForTask(context.task_id);
    if (processCode) this.assertProductionModelEligible(processCode, 'predictEphemeral');
    const healthy = await this.isHealthy();
    if (!healthy) throw new Error('ML 服务不可用（健康检查失败）');
    await this.awaitProcessEngineReady(processCode);
    const modelRunId = await this.assertLoadedModelIsActive(processCode);
    if (expected) {
      expected.confirm();
      if (!isProductionMode() || processCode !== expected.processCode || !modelRunId || modelRunId !== expected.trainingRunId)
        throw new MlLoadedModelMismatchError('正式分析证据的工艺或上岗版本已变更');
    }
    const output = await this.callVersionedPredict({
      task_id: context.task_id,
      task_context: predictionContextForTask(getDatabase(), context.task_id, context.context_json, processCode, true),
      process_code: processCode,
      ...(modelRunId ? { training_run_id: modelRunId } : {}),
    }, modelRunId, processCode);
    // V6.1 M9：反事实复算同样不得把阻断当成「预测出空结果」——调用方按异常降级为
    // unverifiable，而不是拿一份空对照去宣称「施加建议后无变化」。
    expected?.confirm();
    this.assertFeatureContractNotBlocked(output);
    this.assertPredictionNotAbstained(output);
    return output;
  }

  /**
   * P1-01 安全门（2026-07-19 由调用方上收到本层）。
   *
   * 背景：`processCodeForTask` 查不到时返回 undefined → JSON 序列化省略该键 →
   * `ml/server.py:117` **静默回退默认工艺 needle_coke**，即拿针状焦模型给别的工艺
   * 做预测且无任何报错（审查红线：静默模型误用）。此前该门只由各调用方自行实现
   * （external-model-call-service / econ-optimizer-service / scaleup-service /
   * page-ml-monitor），bridge 本身不把关——任何新调用点忘记自查即静默跨工艺。
   *
   * 现在改为**在 bridge 层 fail-closed**：缺 process_code 直接抛错，调用方按需捕获降级。
   * 各调用方原有的前置检查**保留不动**——它们能给出更好的用户提示与审计（如
   * external-model-call-service 落 ML_PREDICT_SKIPPED_NO_PROCESS 审计并返回 degraded），
   * 本层只是最后一道兜底，不是替代品。
   *
   * ⚠ 错误信息刻意包含方法名（predict / predictEphemeral），便于定位是哪条链路被拦。
   */
  private assertProcessCodeForPredict(taskId: number, method: 'predict' | 'predictEphemeral'): void {
    if (this.processCodeForTask(taskId)) return;
    throw new Error(
      `[P1-01] ${method} 拒绝调用：任务 #${taskId} 未落定所属工艺（analysis_tasks.process_code 为空），`
      + '继续调用会静默回退到默认工艺模型（needle_coke）并给出错误工艺的预测。请先为该任务落定工艺。',
    );
  }

  /**
   * V6.8 R8: development/demo may use a locally loaded model without production qualification.
   * This probes the requested process bundle itself; registration/qualification is deliberately
   * not part of this availability check.
   */
  async isModelLoadedForProcess(processCode: string): Promise<boolean> {
    const code = typeof processCode === 'string' ? processCode.trim() : '';
    if (!code) return false;
    // This is an optional DEVELOPMENT availability check before the separate cloud LLM call.
    // Waiting for engine warmup here can stall that path for up to two minutes when the local
    // sidecar is offline. Only report a model that is already loaded; actual predictions keep
    // using awaitProcessEngineReady() and its full warmup window.
    const health = await this.callMLService<MLHealthStatus>('/health', { process_code: code }, 3000);
    return health?.status === 'ok' && health.model_loaded === true;
  }

  /**
   * V6.8 S3-2（R22 / S3-c）：候选模型的**影子预测**——数据引擎在影子期用真实任务的原始包给候选模型出预测，
   * 等化验值回来后与实绩比对，作为上岗的最后一道证据。
   *
   * 三条硬边界（门逐条守，且各有变异反例）：
   *  1. 只接受「本厂真实来源训练、由数据引擎训练、状态为 candidate / validated」的模型——其它一律抛
   *     ShadowPredictionRefusedError（合成 / 测试 / 随包来源、人工训练、已批准 / 已上岗 / 已退役都不行）；
   *  2. 结果**只写预测台账（purpose='SHADOW'）**：绝不调用 saveMLPrediction（不写 ml_prediction_results）、
   *     不返回可被分析链当预测用的结构（返回值只有计数），因此不可能进分析上下文与外发包；
   *  3. H10 起按版本加载：显式请求候选自己的 training_run_id，先核对侧车可加载该版本、预测后核对服务的
   *     就是该版本——对不上就拒绝，不拿别的模型的预测记在候选头上（影子期因此与上岗模型并存、互不顶替）。
   * 模型自己的失败（特征契约阻断、拒答、公式回退）记为失败行（计入影子失败率）；ML 服务不可达这类环境问题照常抛出、不记行。
   */
  async predictShadow(
    modelRegistryId: number,
    rawPackage: { task_id: number; context_json: Record<string, unknown> },
  ): Promise<{ model_registry_id: number; task_id: number; written: number; duplicated: number; failed: number; ood_status: string | null }> {
    const db = getDatabase();
    const modelId = Number(modelRegistryId);
    const row = Number.isSafeInteger(modelId) && modelId > 0 ? db.prepare(`SELECT r.id, r.status, r.process_code, r.training_run_id,
        r.training_run_evidence_id,r.dataset_sha256,run.created_by_user_id, run.source_type, run.status AS run_status, run.data_origin, run.source_reference,
        run.dataset_snapshot_json, run.training_config_json
      FROM ml_model_registry r JOIN model_training_runs run ON run.id=r.training_run_evidence_id
        AND run.training_run_id=r.training_run_id AND run.process_code=r.process_code
        AND run.dataset_sha256=r.dataset_sha256 AND run.lineage_status='active'
      WHERE r.id=?`).get(modelId) as {
        id: number; status: string; process_code: string; training_run_id: string | null; created_by_user_id: number | null;
        training_run_evidence_id: number; dataset_sha256: string;
        source_type: string | null; run_status: string; data_origin: string | null; source_reference: string | null;
        dataset_snapshot_json: string; training_config_json: string | null;
      } | undefined : undefined;
    if (!row) throw new ShadowPredictionRefusedError('SHADOW_MODEL_NOT_FOUND', '影子预测拒绝：模型注册记录不存在');
    if (row.status !== 'candidate' && row.status !== 'validated') {
      throw new ShadowPredictionRefusedError('SHADOW_MODEL_STATUS_NOT_ALLOWED', `影子预测拒绝：只有候选或已验证（未批准）的模型才进影子期，当前状态为 ${row.status}`);
    }
    if (Number(row.created_by_user_id) !== DATA_ENGINE_USER_ID) {
      throw new ShadowPredictionRefusedError('SHADOW_MODEL_NOT_ENGINE_TRAINED', '影子预测拒绝：该模型不是数据引擎训练的（人工训练的模型走模型治理）');
    }
    const evidence = classifyTrainingEvidence({
      status: row.run_status, source_type: row.source_type, source_reference: row.source_reference,
      dataset_snapshot_json: row.dataset_snapshot_json, training_config_json: row.training_config_json,
    });
    if (!evidence.productionGrade || !isEngineAdmittedOrigin(row.data_origin)) {
      throw new ShadowPredictionRefusedError('SHADOW_MODEL_NOT_PRODUCTION_SOURCE',
        `影子预测拒绝：该模型不是用本厂真实来源的数据训练的（${[...evidence.reasons, `数据来源=${row.data_origin ?? '未知'}`].join('；')}）`);
    }
    const taskId = Number(rawPackage?.task_id);
    const task = Number.isSafeInteger(taskId) && taskId > 0
      ? db.prepare('SELECT process_code, data_origin, production_batch_id FROM analysis_tasks WHERE id=?').get(taskId) as
        { process_code: string | null; data_origin: string | null; production_batch_id: string | null } | undefined
      : undefined;
    if (!task || task.process_code !== row.process_code || !isEngineAdmittedOrigin(task.data_origin)) {
      throw new ShadowPredictionRefusedError('SHADOW_TASK_NOT_OBSERVABLE', '影子预测拒绝：任务不存在、工艺不匹配或没有可核验的导入或生产来源');
    }
    let targets: string[] = [];
    try {
      const config = JSON.parse(row.training_config_json || '{}') as { target_field_codes?: unknown };
      targets = Array.isArray(config.target_field_codes) ? config.target_field_codes.map(String).map(x => x.trim()).filter(Boolean) : [];
    } catch { targets = []; }
    if (targets.length === 0) throw new ShadowPredictionRefusedError('SHADOW_MODEL_NOT_FOUND', '影子预测拒绝：训练收据没有声明预测目标');

    // The global health endpoint describes the default bundle, not this candidate.
    // Wait for this process and still require an exact loadable training version.
    const health = await this.awaitProcessEngineReady(row.process_code);
    if (!health || health.status !== 'ok' || !['ready','degraded'].includes(health.service_state)) {
      throw new Error('当前候选工艺的 ML 服务未就绪');
    }
    // H10：显式请求候选自己的版本；侧车不能加载该版本（不存在 / 工件不全 / 校验失败）就拒绝，绝不回退到别的版本。
    const candidateRunId = String(row.training_run_id || '').trim();
    if (!candidateRunId) {
      throw new ShadowPredictionRefusedError('SHADOW_MODEL_NOT_LOADED', '影子预测拒绝：候选模型没有训练身份（training_run_id），无法指名版本');
    }
    try { await this.requireVersionLoadable(row.process_code, candidateRunId); }
    catch (error) {
      if (!isMlLoadedModelMismatch(error)) throw error;
      throw new ShadowPredictionRefusedError('SHADOW_MODEL_NOT_LOADED',
        `影子预测拒绝：侧车无法加载这个候选模型的版本（${(error as Error).message}）`);
    }

    let output: MLPredictionOutput | null = null;
    let modelFailure = false;
    try {
      output = await this.callVersionedPredict({
        task_id: taskId,
        task_context: predictionContextForTask(db, taskId, rawPackage.context_json, row.process_code),
        process_code: row.process_code, training_run_id: candidateRunId,
      }, candidateRunId, row.process_code);
      this.assertFeatureContractNotBlocked(output);
      this.assertModelBackedPrediction(output, row.process_code);
      this.assertPredictionNotAbstained(output);
    } catch (error) {
      if (isMlFeatureContractBlocked(error) || isMlPredictionAbstained(error)
        || /没有可用的训练模型|灰箱组合已阻断/.test(String((error as Error)?.message || ''))) modelFailure = true;
      else throw error;
    }
    const oodStatus = output?.ood_status ?? null;
    const oodFlag = oodStatus === 'out_of_dist' ? true : (oodStatus === 'in_dist' || oodStatus === 'near_boundary' ? false : null);
    const parsed = modelFailure || !output ? [] : parsePredictionTargets(output.prediction_json);
    const byField = new Map(parsed.map(item => [item.field_code, item] as const));
    // An awaited sidecar request must not relabel an old prediction with a newer batch.
    // Recheck the epoch and task owner before recording even a failed attempt.
    const live = db.prepare(`SELECT 1 FROM ml_model_registry m
      JOIN model_training_runs train ON train.id=m.training_run_evidence_id AND train.process_code=m.process_code
        AND train.training_run_id=m.training_run_id AND train.dataset_sha256=m.dataset_sha256
      JOIN analysis_tasks t ON t.id=? AND t.process_code=m.process_code
      WHERE m.id=? AND m.status IN ('candidate','validated') AND m.process_code=? AND m.training_run_id=?
        AND m.training_run_evidence_id=? AND m.dataset_sha256=? AND train.status=?
        AND train.lineage_status='active' AND train.data_origin=? AND train.created_by_user_id=?
        AND t.data_origin=? AND t.production_batch_id IS ?`).get(taskId,modelId,row.process_code,candidateRunId,
          row.training_run_evidence_id,row.dataset_sha256,row.run_status,row.data_origin,DATA_ENGINE_USER_ID,
          task.data_origin,task.production_batch_id);
    if (!live) throw new ShadowPredictionRefusedError('SHADOW_TASK_NOT_OBSERVABLE', '预测等待期间模型、来源或任务批次已变化，本次不登记');
    const result = { model_registry_id: modelId, task_id: taskId, written: 0, duplicated: 0, failed: 0, ood_status: oodStatus as string | null };
    for (const target of targets) {
      const item = byField.get(target);
      const failed = !item || item.predicted_value == null;
      const id = predictionObservationService.recordShadowPrediction({
        model_registry_id: modelId, task_id: taskId, target_field_code: target,
        predicted_value: failed ? null : item!.predicted_value,
        predicted_lower: failed ? null : item!.predicted_lower, predicted_upper: failed ? null : item!.predicted_upper,
        ood_flag: failed ? null : oodFlag,
      }, DATA_ENGINE_DISPLAY_NAME);
      if (id === null) result.duplicated += 1; else result.written += 1;
      if (failed && id !== null) result.failed += 1;
    }
    return result;
  }

  /**
   * V6.8 S3-c（复核阻断 A）→ H10：生产模式下，正式预测必须用**上岗模型自己的版本**。
   * 返回要请求的上岗版本 training_run_id（开发 / 演示模式、无上岗模型返回 undefined——后者已由
   * assertProductionModelEligible 拒绝）；上岗版本没有训练身份或侧车不可加载（版本不存在 / 工件不全 /
   * 信任校验失败 / 取不到）一律抛 MlLoadedModelMismatchError，宁可不用 ML，也不拿别的版本的权重出预测。
   */
  private async assertLoadedModelIsActive(processCode: string | undefined): Promise<string | undefined> {
    if (!processCode || !isProductionMode()) return undefined;
    const eligibility = resolveActiveQualifiedModel(processCode);
    if (!eligibility.eligible) return undefined;   // 无上岗模型已由 assertProductionModelEligible 拒绝
    const wanted = String(eligibility.model.training_run_id || '').trim();
    if (!wanted) {
      throw new MlLoadedModelMismatchError(`上岗模型没有训练身份（工艺 ${processCode}），侧车无法指名加载其版本，本次不使用本地模型预测`);
    }
    await this.requireVersionLoadable(processCode, wanted);
    return wanted;
  }

  /**
   * V6.8 H12：其余推断端点（漂移 / 反算 / 主动采样 / 机理发现 / 模型卡证据）的版本解析。
   * 显式给了版本就用它；否则生产模式取上岗模型的 training_run_id（开发 / 演示模式 → undefined，行为与 H12 之前一致；
   * 生产模式无上岗模型 → MlLoadedModelMismatchError（fail-closed））。上岗模型没有训练身份 → MlLoadedModelMismatchError。
   * verifyLoadable：先问侧车该版本能否加载（重型端点用；每秒轮询的 status / cancel 不做，端点自己 fail-closed）。
   */
  private async resolveEndpointVersion(processCode: string | undefined, explicit?: unknown, verifyLoadable = false): Promise<string | undefined> {
    const given = typeof explicit === 'string' ? explicit.trim() : '';
    if (given) return given;
    const pc = String(processCode || '').trim();
    if (!pc || !isProductionMode()) return undefined;
    const eligibility = resolveActiveQualifiedModel(pc);
    // R1 复核：生产模式没有上岗模型 → 与 /predict 同口径 fail-closed。不带版本去取「最近一次训练」，
    // 等于拿未上岗的权重给正式分析出数。
    if (!eligibility.eligible) {
      throw new MlLoadedModelMismatchError(`工艺 ${pc} 没有可用于生产的已上岗模型（${eligibility.reasonCode}），本次不使用本地模型`);
    }
    const wanted = String(eligibility.model.training_run_id || '').trim();
    if (!wanted) {
      throw new MlLoadedModelMismatchError(`上岗模型没有训练身份（工艺 ${pc}），侧车无法指名加载其版本，本次不使用本地模型`);
    }
    if (verifyLoadable) await this.requireVersionLoadable(pc, wanted);
    return wanted;
  }

  /**
   * V6.8 H12：带版本调用侧车端点并核对回报版本（与 callVersionedPredict 同口径）。
   * 请求了版本而侧车回 409 ML_VERSION_UNAVAILABLE / 回报的 served_training_run_id 对不上（含旧侧车不回报）
   * → MlLoadedModelMismatchError（fail-closed，绝不回退到最近一次训练）。没请求版本 → 原样调用。
   */
  private async callVersionedEndpoint<T>(
    path: string, payload: Record<string, unknown>, timeoutMs: number | undefined,
    trainingRunId: string | undefined, processCode: string | undefined,
  ): Promise<T> {
    if (!trainingRunId) return this.callMLService<T>(path, payload, timeoutMs);
    let output: T;
    try {
      output = await this.callMLService<T>(path, { ...payload, training_run_id: trainingRunId }, timeoutMs);
    } catch (error) {
      if (/ML_VERSION_UNAVAILABLE/.test(String((error as Error)?.message || ''))) {
        throw this.versionUnavailableError(error, processCode || '', trainingRunId);
      }
      throw error;
    }
    const served = String((output as { served_training_run_id?: unknown } | null)?.served_training_run_id ?? '').trim();
    if (served !== trainingRunId) {
      throw new MlLoadedModelMismatchError(
        `侧车返回的结果不是请求的模型版本（工艺 ${processCode || '未知'}，请求 ${trainingRunId}，实际 ${served || '未声明'}），本次不使用本地模型`);
    }
    return output;
  }

  /**
   * H10：问侧车「这个版本你能不能加载」（同时预热侧车的版本缓存）。侧车回 409 ML_VERSION_UNAVAILABLE、
   * 回应对不上请求的版本、或根本取不到（旧侧车没有该端点 / 不可达）→ 一律 MlLoadedModelMismatchError。
   */
  private async requireVersionLoadable(processCode: string, trainingRunId: string): Promise<void> {
    const wanted = String(trainingRunId || '').trim();
    let status: { loadable?: boolean; training_run_id?: string | null } | null = null;
    try {
      status = await this.callMLService<{ loadable?: boolean; training_run_id?: string | null }>(
        '/model_version_status', { process_code: processCode, training_run_id: wanted }, 60000);
    } catch (error) {
      throw this.versionUnavailableError(error, processCode, wanted);
    }
    if (!status || status.loadable !== true || String(status.training_run_id || '').trim() !== wanted) {
      throw new MlLoadedModelMismatchError(`侧车无法加载已上岗版本（工艺 ${processCode}，版本 ${wanted}），本次不使用本地模型预测`);
    }
  }

  private versionUnavailableError(error: unknown, processCode: string, trainingRunId: string): MlLoadedModelMismatchError {
    if (isMlLoadedModelMismatch(error)) return error as MlLoadedModelMismatchError;
    const text = String((error as Error)?.message || error || '');
    const reason = /"reason_code"\s*:\s*"([A-Z_]+)"/.exec(text)?.[1];
    const detail = /ML_VERSION_UNAVAILABLE/.test(text)
      ? `侧车报告该版本不可用${reason ? `（${reason}）` : ''}`
      : '取不到侧车的版本状态';
    return new MlLoadedModelMismatchError(`侧车无法加载已上岗版本（工艺 ${processCode}，版本 ${trainingRunId}）：${detail}，本次不使用本地模型预测`);
  }

  /**
   * H10：带版本的 /predict。请求指名版本时，侧车回应必须自报同一个版本（served_training_run_id），
   * 否则（旧侧车忽略版本参数、或服务了别的版本）一律按不一致拒用——这是「不得回退到别的版本静默预测」的主进程侧兜底。
   */
  private async callVersionedPredict(payload: Record<string, unknown>, trainingRunId: string | undefined, processCode: string | undefined): Promise<MLPredictionOutput> {
    let output: MLPredictionOutput;
    try {
      output = await this.callMLService<MLPredictionOutput>('/predict', payload);
    } catch (error) {
      if (trainingRunId && /ML_VERSION_UNAVAILABLE/.test(String((error as Error)?.message || ''))) {
        throw this.versionUnavailableError(error, processCode || '', trainingRunId);
      }
      throw error;
    }
    if (trainingRunId) {
      const served = String(output?.served_training_run_id ?? '').trim();
      if (served !== trainingRunId) {
        throw new MlLoadedModelMismatchError(
          `侧车返回的预测不是已上岗版本（工艺 ${processCode || '未知'}，请求 ${trainingRunId}，实际 ${served || '未声明'}），本次不使用本地模型预测`);
      }
    }
    return output;
  }

  /**
   * H10：清理旧版本目录。保留最近 keepRecent 个 + protectedRunIds（上岗 / 影子期 / 已批准，由调用方点名）+
   * 工艺当前「最近一次训练」；返回被删与保留的版本号，调用方负责写审计。
   */
  async pruneModelVersions(processCode: string, keepRecent: number, protectedRunIds: string[]): Promise<{ ok: boolean; removed: string[]; kept: string[]; protected_present: string[]; error?: string }> {
    return this.callMLService('/prune_versions', { process_code: processCode, keep_recent: keepRecent, protected_run_ids: protectedRunIds }, 60000);
  }

  /** V6.8 D2: production predictions require a qualified, non-synthetic registered model. */
  private assertProductionModelEligible(processCode: string, method: 'predict' | 'predictEphemeral'): void {
    if (!isProductionMode()) return; // bundled models remain available for non-production demonstrations
    const eligibility = resolveActiveQualifiedModel(processCode);
    if (!eligibility.eligible) {
      throw new Error(`[V6.8 D2] ${method} 拒绝调用：工艺 ${processCode} 没有可用于生产的已上岗模型（${eligibility.reasonCode}）`);
    }
  }

  /**
   * #18/#25 P4：查任务所属工艺（→ analysis_tasks.process_code），供 ML 按工艺路由模型。
   * 查不到返回 undefined。⚠ predict/predictEphemeral 已由 assertProcessCodeForPredict
   * 前置拦截，故它们不会真的把 undefined 发出去；其余调用方仍按缺省语义处理。
   */
  private processCodeForTask(taskId: number): string | undefined {
    try {
      const { getDatabase } = require('../main/database') as typeof import('../main/database');
      const row = getDatabase()
        .prepare('SELECT process_code FROM analysis_tasks WHERE id = ?')
        .get(taskId) as { process_code?: string | null } | undefined;
      // ⚠ 必须 trim 后判空：`'   '` 是 JS 真值，原实现会当作有效工艺码放行，
      //   发给 ML 后匹配不到任何引擎 → 仍旧回退默认工艺 needle_coke（SP101-3 实测抓到）。
      const raw = row && typeof row.process_code === 'string' ? row.process_code.trim() : '';
      return raw ? raw : undefined;
    } catch {
      return undefined;
    }
  }

  // 审查 P3-01：findSimilarTasks（/similar）+ computeAnomaly（/anomaly）为假数据端点，已删除。
  //   相似案例用真实 CBR（taskRepository.findSimilarArchivedTasks）；异常用 OOD/MSPC。

  /**
   * G8：MASS 历史相似工况检索。query/series 为同字段的数值序列（主进程从 historian 取），
   * 返回 series 中与 query 最相似的 top-k 片段起始下标 + z-规格化距离。
   * excludeStart=查询窗在 series 中的起始下标（排除自匹配）。
   */
  async similarEpisodes(
    query: number[], series: number[], topK: number, excludeStart?: number,
  ): Promise<{ ok: boolean; episodes?: Array<{ start_idx: number; distance: number }>; m?: number; n?: number; error?: string }> {
    return this.callMLService('/similar_episodes', {
      query, series, top_k: topK,
      ...(excludeStart !== undefined ? { exclude_start: excludeStart } : {}),
    });
  }

  /** C4s：严格离线批次检索；缺 SHAP 或轨迹时 ML 端会显式降级，不生成伪完整证据。 */
  async similarBatches(payload: {
    process_code: string;
    query: { process_code: string; batch_id: string | number; features: Record<string, number>; trajectory?: number[] };
    candidates: Array<{ process_code: string; batch_id: string | number; id?: string | number; features: Record<string, number | null>; trajectory?: number[] }>;
    shap_importance?: Record<string, number>;
    top_k?: number;
  }): Promise<{
    ok: boolean; process_code?: string; available?: boolean; matches?: Array<{
      process_code: string;
      batch_id: string | number; similarity: number; static_mahalanobis_distance: number | null;
      trajectory_dtw_distance: number | null; evidence_status: 'COMPLETE' | 'PARTIAL'; evidence_reasons: string[];
    }>; feature_count?: number; warnings?: string[]; reason?: string; error?: string;
  }> {
    return this.callMLService('/similar_batches', payload);
  }

  /** GP-BO 只消费主进程在任务授权后编译的约束集，不接受裸请求。正式版自动核对上岗模型，调试必须显式选版。 */
  async suggestSampling(request: {
    process_code: string;
    task_id: number;
    training_run_id?: string;
    acquisition: 'explore' | 'auto';
    top_k: number;
    target?: string;
    measured: string[];
    uncertainty: Record<string, number>;
  }, set: ConstraintSet, confirmAccess?: () => void): Promise<{
    served_training_run_id?: string; process_code?: string; task_id?: number; constraint_set_sha256?: string;
    ok: boolean;
    suggestions?: Array<{ optimizer_generated: true; combo: Record<string, number>; score: number; predicted_value: number | null; interval_width: number | null; gp_mean: number | null; gp_std: number | null; interval_validation?: { passed: boolean; checks: Array<Record<string, unknown>> } }>;
    acquisition_used?: string; fallback_reason?: string | null; target?: string | null; available_targets?: string[]; n_candidates?: number; adjustable?: string[]; note?: string; error?: string; code?: string; constraint_blocked?: boolean; constraint_reason?: string;
  }> {
    if (!set || set.operation !== 'GPBO' || !request?.process_code?.trim() || set.process_code !== request.process_code ||
        !Number.isSafeInteger(request.task_id) || request.task_id <= 0 || set.task_id !== request.task_id ||
        !Array.isArray(request.measured) || !['auto', 'explore'].includes(request.acquisition) ||
        !Number.isSafeInteger(request.top_k) || request.top_k < 1 || request.top_k > 10) {
      throw new Error('采样缺少主进程编译的同任务约束');
    }
    const { process_code, task_id, acquisition, top_k, target, uncertainty } = request;
    const opt = constraintCompilerService.toOptimizerPayload(set);
    const { content_sha256: digest, ...source } = set;
    const { bounds, max_step_change, mechanism_constraints } = set.adapters.gpbo;
    // 摘要格式不是身份证明；重新计算源码集，再逐项核对优化器投影，缺一项也不能降级到旧协议。
    if (constraintSetSha256(source) !== digest || opt.constraint_set_sha256 !== digest ||
        !['READY', 'DEGRADED'].includes(set.status) || opt.constraint_status !== set.status ||
        set.failure_codes.length || !isDeepStrictEqual(opt.constraint_failures, []) ||
        !isDeepStrictEqual(opt.mv_whitelist, set.mv_whitelist) || !isDeepStrictEqual(opt.current_values, set.current_values) ||
        !isDeepStrictEqual(opt.bounds, bounds) || !isDeepStrictEqual(opt.limits, set.adapters.what_if.limits) ||
        !isDeepStrictEqual(opt.max_step_change, max_step_change) || !isDeepStrictEqual(opt.mechanism_constraints, mechanism_constraints)) {
      throw new Error('采样约束编译失败或证据不一致');
    }
    const mv = new Set(set.mv_whitelist);
    // 三层任务值共用同一摘要，但仅发送前置核对过的本任务过程实测。非 MV 可作基准，不能进入搜索框。
    const current_values = Object.fromEntries(request.measured.map(code => [code, set.current_values[code]]));
    if (!mv.size || mv.size !== set.mv_whitelist.length ||
        Object.values(current_values).some(value => !Number.isFinite(value)) ||
        set.mv_whitelist.some(code => !code || classifyWindowFeatureKey(code).entryId !== 'window.mean' ||
          !Number.isFinite(current_values[code]) || !bounds[code] || !bounds[code].every(Number.isFinite) ||
          bounds[code][0] >= bounds[code][1])) {
      throw new Error('可调参数白名单、实测工况或安全边界无效');
    }
    const rules = mechanism_constraints.map((item, index) => ({
      id: index + 1, name: item.constraint_id, expr: item.expr, criterion_type: 'boolean', range_lo: null, range_hi: null,
    }));
    const payload = {
      process_code, task_id, acquisition, top_k, ...(target ? { target } : {}), uncertainty,
      bounds: Object.fromEntries(set.mv_whitelist.map(code => [code, bounds[code]])),
      limits: Object.fromEntries(set.adapters.what_if.limits.map(row => [row.field_code, [row.min, row.max]])),
      max_step_change: opt.max_step_change, mechanism_constraints: rules, current_values,
      mv_whitelist: opt.mv_whitelist, constraint_set_sha256: opt.constraint_set_sha256,
      constraint_status: opt.constraint_status, constraint_failures: opt.constraint_failures,
    };
    // 通用 resolveEndpointVersion 遇到显式版本会跳过预检；采样不能走那个分支。
    const mode = getActiveMode();
    const explicit = Object.hasOwn(request, 'training_run_id');
    let runId: string;
    if (mode === 'PRODUCTION') {
      if (explicit) throw new MlLoadedModelMismatchError('生产模式只能使用本工艺已上岗版本，不接受自选模型版本');
      const active = await this.resolveEndpointVersion(process_code, undefined, true);
      if (!active) throw new MlLoadedModelMismatchError('主动采样需要本工艺已核验的上岗版本');
      runId = active;
    } else {
      // 与 TrainingEngine.normalize_version_id 一致：不得 trim、补全或把空值解释为最近版本。
      const selected = request.training_run_id;
      if (mode !== 'DEVELOPMENT' || !explicit || typeof selected !== 'string' ||
          !/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9_-])?$/.test(selected)) {
        throw new MlLoadedModelMismatchError('调试采样必须明确选择本工艺的模型版本');
      }
      runId = selected;
      // 用版本引擎实际加载后的身份核对工艺与版本，不用最近训练或生产上岗指针代替。
      const status = await this.callMLService<Record<string, unknown>>(
        '/model_version_status', { process_code, training_run_id: runId }, 60000,
      ).catch(() => { throw new MlLoadedModelMismatchError('调试所选版本无法加载，请核对工艺和版本'); });
      if (status?.ok !== true || status.loadable !== true || status.process_code !== process_code || status.training_run_id !== runId) {
        throw new MlLoadedModelMismatchError('调试版本与侧车已加载的工艺或模型版本不一致');
      }
    }
    if (getActiveMode() !== mode) throw new MlLoadedModelMismatchError('采样预检期间运行模式已切换');
    confirmAccess?.();
    type Result = Awaited<ReturnType<MLBridgeService['suggestSampling']>>;
    const result = await this.callVersionedEndpoint<Result>('/suggest_sampling', payload, undefined, runId, process_code);
    if (getActiveMode() !== mode || result?.served_training_run_id !== runId) {
      throw new MlLoadedModelMismatchError('采样期间运行模式或模型版本已变化');
    }
    const blocked = (reason: string): Result => ({
      ok: false, suggestions: [], constraint_blocked: true, constraint_reason: reason, code: reason,
    });
    if (result.suggestions === undefined || (Array.isArray(result.suggestions) && !result.suggestions.length)) return result;

    // 不发布无同任务回执、冒用旧版或越权的结果。整批拒绝而非只摘掉越界键，避免改变预测点。
    const adjustable = result.adjustable;
    if (result.ok !== true || result.constraint_blocked || !Array.isArray(result.suggestions) ||
        result.suggestions.length > top_k || result.process_code !== process_code || result.task_id !== task_id ||
        result.constraint_set_sha256 !== digest || (target && result.target !== target) ||
        (result.acquisition_used !== 'interval_ood' && !(acquisition === 'explore' && result.acquisition_used === 'explore')) ||
        !Array.isArray(adjustable) || !adjustable.length || new Set(adjustable).size !== adjustable.length ||
        adjustable.some(code => !mv.has(code)) || (mode === 'PRODUCTION' && await this.resolveEndpointVersion(process_code) !== runId)) {
      return blocked('SAMPLING_RECEIPT_MISMATCH');
    }
    for (const item of result.suggestions) {
      const checks = item?.interval_validation?.checks;
      if (item?.interval_validation?.passed !== true || !Array.isArray(checks) || checks.length !== rules.length ||
          rules.some((rule, i) => checks[i]?.id !== rule.id || checks[i]?.name !== rule.name || checks[i]?.passed !== true)) {
        return blocked('MECHANISM_INTERVAL_VALIDATION_MISSING');
      }
      const point = item.combo;
      if (item.optimizer_generated !== true || !Number.isFinite(item.score) || !Number.isFinite(item.predicted_value) ||
          !point || typeof point !== 'object' || Array.isArray(point) || Object.keys(point).length !== adjustable.length ||
          adjustable.some(code => !Object.hasOwn(point, code) || !Number.isFinite(point[code]) ||
            point[code] < bounds[code][0] || point[code] > bounds[code][1]) ||
          !constraintCompilerService.evaluateCandidate(set, point).passed) {
        return blocked('SAMPLING_COMBO_REJECTED');
      }
    }
    return result;
  }

  /**
   * G5：符号回归机理发现（SINDy）。从数据池取 (target, inputs)，候选项库 + LASSO/BIC 稀疏拟合，
   * 返回 1~3 个可读工程公式候选（每个 ≤4 项）+ train/CV R²。门控 n≥100。
   */
  async discoverCorrelations(target: string, inputs: string[], processCode?: string): Promise<{
    ok: boolean;
    target?: string; n_samples?: number; library_size?: number; small_sample_warning?: boolean;
    candidates?: Array<{ criterion: string; formula: string; intercept: number; train_r2: number; cv_r2: number | null; terms: Array<{ term: string; coef: number }> }>;
    error?: string;
  }> {
    // R14 ⑤：带上工艺码——侧车按 process_code 路由到该工艺的引擎束；缺省时落到默认工艺，
    // 页面选的是 A 工艺、跑的却是默认工艺的数据池（Z1 ML 普查发现）。
    const payload: Record<string, unknown> = { target, inputs };
    if (processCode) payload.process_code = processCode;
    // V6.8 H12：生产模式带上岗版本——侧车先做同一套版本加载与信任校验（机理发现本身拟合工艺数据池）。
    const runId = await this.resolveEndpointVersion(processCode, undefined, true);
    return this.callVersionedEndpoint('/discover_correlations', payload, undefined, runId, processCode);
  }

  /** R14 ⑤：当前工艺数据池各字段的有效数值条数（与机理发现门控同口径），供下拉只列有数据的字段。 */
  async dataPoolColumns(processCode?: string): Promise<{ ok: boolean; total_rows?: number; columns?: Record<string, number>; error?: string }> {
    const payload: Record<string, unknown> = {};
    if (processCode) payload.process_code = processCode;
    return this.callMLService('/data_pool_columns', payload);
  }

  /**
   * 侧车 schema 是缓存。必须回显同一工艺和配置版本；连接通但用了其他 schema 也拒绝入池。
   */
  async publishTrainingConfig(config: TrainingConfig) {
    const result = await this.callMLService<{
      ok: boolean; process_code?: string; config_revision?: number; error?: string; code?: string;
    }>('/set_schema', trainingConfigRequest(config));
    if (result?.ok !== true || result.process_code !== config.processCode || result.config_revision !== config.revision) {
      throw new TrainingConfigError(result?.code || 'TRAINING_CONFIG_ACK_MISMATCH',
        result?.error || '侧车未确认当前工艺与配置版本，已停止入池。');
    }
    return result;
  }

  async trainConfiguredSamples(
    config: TrainingConfig,
    samples: Record<string, unknown>[],
    trainingRunId: string,
    replacePool: boolean,
    featureSchemaHash: string,
  ) {
    if (readTrainingConfig(getDatabase(), config.processCode)?.revision !== config.revision) {
      throw new TrainingConfigError('TRAINING_CONFIG_REVISION_MISMATCH', '训练配置已变化，请按新版本重新发起。');
    }
    await this.publishTrainingConfig(config);
    const { validation, override } = trainingValidationForSamples(config, samples);
    const result = await this.trainFromSamples(samples, config.processCode, trainingRunId, replacePool, featureSchemaHash,
      { revision: config.revision, validationOverride: override });
    return { result, validation };
  }

  /**
   * 从 JSON 样本列表训练模型（异步，立即返回）
   */
  async trainFromSamples(
    samples: Record<string, unknown>[],
    processCode?: string,
    trainingRunId?: string,
    replacePool = false,
    /**
     * V6.7 J30：本批样本的稳态窗特征契约哈希（winfeat.vN）。
     * 侧车据此拒收与池内不同口径的样本——升版后同名列换语义，混训出的指标不可解释。
     */
    featureSchemaHash?: string,
    contract?: { revision: number; validationOverride?: { mode?: string; group_field: string | null; time_field: string | null; folds: number } },
  ): Promise<{ ok: boolean; added?: number; total?: number; error?: string; code?: string }> {
    // #18/#25 P4b：按工艺路由训练池（缺省 → Python 端默认 needle_coke 引擎束）
    const payload: Record<string, unknown> = { samples };
    if (processCode) payload.process_code = processCode;
    if (trainingRunId) payload.training_run_id = trainingRunId;
    if (replacePool) payload.replace_pool = true;
    if (featureSchemaHash) payload.window_feature_schema_hash = featureSchemaHash;
    if (contract) {
      payload.config_revision = contract.revision;
      if (contract.validationOverride) payload.validation_override = contract.validationOverride;
    }
    return this.submitTraining(() => this.callMLService<{ ok: boolean; added?: number; total?: number; error?: string; code?: string }>('/train', payload, ML_SERVICE_TIMEOUT));
  }

  /**
   * 从 Excel 文件路径训练模型（异步，立即返回）
   */
  async trainFromExcel(filePath: string, processCode: string, fileSha: string,
    config: ExcelTrainingConfig, trainingRunId: string): Promise<{
    ok: boolean; message?: string; error?: string; process_code?: string; training_run_id?: string;
  }> {
    return this.submitTraining(() => this.callMLService('/train_from_excel', {
      file_path: filePath, process_code: processCode, expected_sha256: fileSha, excel_config: config,
      training_run_id: trainingRunId,
    }, ML_SERVICE_TIMEOUT));
  }

  async awaitExcelTrainingOutcome(processCode: string, trainingRunId: string, budgetMs = 30 * 60_000): Promise<ExcelTrainingOutcome> {
    const until = Date.now() + budgetMs;
    let missing = 0;
    while (Date.now() < until) {
      try {
        const outcome = await this.callMLService<ExcelTrainingOutcome>('/excel_training_outcome',
          { process_code: processCode, training_run_id: trainingRunId }, ML_STATUS_REQUEST_TIMEOUT_MS);
        if (outcome.process_code === processCode && outcome.training_run_id === trainingRunId) {
          if (outcome.status === 'done' || outcome.status === 'failed') return outcome;
          missing = outcome.status === 'training' ? 0 : missing + 1;
        } else missing++;
      } catch { missing++; }
      if (missing >= 8) break; // 服务退出或无本作业；不能用旧模型代替。
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    return { status: 'unknown', process_code: processCode, training_run_id: trainingRunId,
      message: '未能确认本次 Excel 训练已结束；请核对该工艺的训练历史。' };
  }

  /**
   * 训练前只读预检：返回列匹配 / 行级有效性 / 与池内重复统计（不写数据池、不触发训练）。
   */
  async validateExcel(filePath: string, processCode: string, fileSha: string, config: ExcelTrainingConfig): Promise<{
    ok: boolean; error?: string; process_code?: string; file_sha256?: string;
    total?: number; trainable?: number; missing_label_rows?: number; missing_feature_rows?: number;
    dup_in_file?: number; dup_in_pool?: number; new_trainable?: number;
    feat_cols?: string[]; label_cols?: string[]; missing_features?: string[]; missing_labels?: string[];
    fuzzy_applied?: string[]; pool_size?: number; enough?: boolean;
  }> {
    return this.callMLService('/validate_excel', {
      file_path: filePath, process_code: processCode, expected_sha256: fileSha, excel_config: config,
    }, 30000);
  }

  /**
   * 导出训练样本 Excel 模板（带列名/中文标签/格式提示/示例数据/使用说明）
   */
  async exportTemplate(
    outputPath: string,
    opts?: {
      processCode?: string;
      featureCols?: string[];
      labelCols?: string[];
      colMeta?: Record<string, { cn?: string; unit?: string }>;
    },
  ): Promise<{ ok: boolean; file_path?: string; feature_count?: number; label_count?: number; error?: string }> {
    return this.callMLService('/export_template', {
      output_path: outputPath,
      process_code: opts?.processCode || undefined,
      feature_cols: opts?.featureCols || undefined,
      label_cols: opts?.labelCols || undefined,
      col_meta: opts?.colMeta || undefined,
    }, 30000);
  }

  /**
   * P0-B1：解析 DCS 历史导出 XLSX（openpyxl 读首个 sheet → 行数组）。
   * max_rows 限制返回行数（预览用 50，正式导入用 500001 以便检测超限）。
   */
  async parseHistorianXlsx(filePath: string, maxRows?: number): Promise<{ ok: boolean; rows?: (string | number | null)[][]; total_rows?: number; error?: string }> {
    return this.callMLService('/parse_historian_xlsx', { file_path: filePath, max_rows: maxRows ?? 0 }, ML_SERVICE_TIMEOUT);
  }

  /**
   * P0-B3：解析化验报告 XLSX（openpyxl 读首个 sheet → 所有非空单元格坐标）。
   * 返回 [[row_idx, col_idx, value], ...] 供主进程做模板映射。
   */
  async parseLabXlsx(filePath: string): Promise<{ ok: boolean; cells?: [number, number, string | number][]; row_count?: number; col_count?: number; error?: string }> {
    return this.callMLService('/parse_lab_xlsx', { file_path: filePath }, ML_SERVICE_TIMEOUT);
  }

  /**
   * P0-B2：OCR 图像文字识别（PaddleOCR 可选依赖）。
   * PaddleOCR 未安装时返回 {available:false, error}，主进程据此优雅降级。
   * 接收 base64 编码图像数据（PNG/JPG），返回识别文本块列表。
   */
  async ocrExtract(imageBase64: string): Promise<{
    available: boolean;
    results?: Array<{ text: string; box: number[][]; confidence: number }>;
    error?: string;
  }> {
    const healthy = await this.isHealthy().catch(() => false);
    if (!healthy) return { available: false, error: 'ML 服务离线' };
    // 首次调用会触发 PaddleOCR 模型下载 + 初始化（CPU 上常需 1~2 分钟），30s 远不够 → 冷启动必超时。
    // 放宽到 180s 覆盖冷启动；模型常驻后单张识别仍是秒级，不影响正常路径。
    return this.callMLService('/ocr_extract', { image_base64: imageBase64 }, 180000);
  }

  /**
   * G6：物性查询（CoolProp）。
   * ML 服务离线或 CoolProp 不可用时返回 {ok:true, source:'none'}。
   * 调用方应在 source='none' 时回退 prop-correlation-service 关联式。
   */
  async propLookup(fluid: string, T_C: number, P_MPa: number): Promise<{
    ok: boolean;
    source: string;
    coolprop_available?: boolean;
    rho?: number | null;
    mu?: number | null;
    cp?: number | null;
    h?: number | null;
    psat?: number | null;
    tsat?: number | null;
    error?: string;
  }> {
    const healthy = await this.isHealthy().catch(() => false);
    if (!healthy) return { ok: true, source: 'none', coolprop_available: false };
    return (this.callMLService('/prop_lookup', { fluid, T_C, P_MPa }) as Promise<{
      ok: boolean; source: string; coolprop_available?: boolean;
      rho?: number | null; mu?: number | null; cp?: number | null;
      h?: number | null; psat?: number | null; tsat?: number | null; error?: string;
    }>).catch(() => ({
      ok: true, source: 'none', coolprop_available: false,
    }));
  }

  /**
   * 动态设置训练特征列和标签列（优先级高于 Python 侧硬编码列表）
   *
   * P6-2：可选携带单调约束 monotonic = {feature_code: {target_field_code: 1|-1}}。
   * Python 侧训练时按 feature_cols 顺序逐目标构造 monotone_constraints 元组
   * （顺序对齐由 Python 端依据本次 feature_cols 重建，元组下标 ↔ 特征列严格对应）。
   */
  async setSchema(
    featureCols: string[],
    labelCols: string[],
    monotonic?: Record<string, Record<string, number>>,
    modelType?: string,
    baselines?: Record<string, { type: string; features: string[] }>,
    chainedTargets?: boolean,
    processCode?: string,
    validation?: { mode?: 'random_kfold' | 'group_batch' | 'time_rolling' | 'time_rolling_batch'; groupField?: string; timeField?: string; folds?: number },
    /**
     * V6.1 M9：稳态窗特征契约 {version, hash}（winfeat.v1…）。Python 写进模型工件，
     * 预测时据以判定契约一致性与缺失降级；不传则 Python 用其内置镜像当前版本兜底。
     */
    windowFeatureSchema?: { version: string; hash: string },
  ): Promise<{ ok: boolean; feature_count?: number; label_count?: number; error?: string }> {
    const payload: Record<string, unknown> = { feature_cols: featureCols, label_cols: labelCols };
    // #18/#25 P4b：按工艺路由 schema（缺省 → Python 端默认 needle_coke 引擎束）
    if (processCode) payload.process_code = processCode;
    if (windowFeatureSchema) payload.window_feature_schema = windowFeatureSchema;
    if (monotonic && Object.keys(monotonic).length > 0) payload.monotonic = monotonic;
    // G1：算法选择（xgboost 默认 / random_forest / lightgbm / pls）。仅在显式指定时透传，
    // 不传则 Python 端默认 xgboost（向后兼容）。
    if (modelType) payload.model_type = modelType;
    // P6-5：灰箱物理基线 {target: {type:'linear', features:[...]}}（仅启用的目标）
    if (baselines && Object.keys(baselines).length > 0) payload.baselines = baselines;
    // P6-6：链式多目标开关（仅在显式开启时透传，Python 端默认 false 向后兼容）
    if (chainedTargets) payload.chained_targets = true;
    if (validation?.mode) payload.validation_mode = validation.mode;
    if (validation?.groupField) payload.validation_group_field = validation.groupField;
    if (validation?.timeField) payload.validation_time_field = validation.timeField;
    if (validation?.folds != null) payload.validation_folds = validation.folds;
    return this.callMLService('/set_schema', payload);
  }

  /**
   * 原料反推：给定目标产品质量，反推最优原料配方（scipy 差分进化优化 + SLSQP 精化）
   * P2-T3：物理约束 physical_constraints（质量守恒/单调性）
   * P2-T6：Pareto 多目标，num_pareto_solutions >= 2 时返回 pareto_solutions 数组
   */
  async reverseInfer(payload: {
    task_id?: number;
    training_run_id?: string;
    prediction_context?: Record<string, unknown>;
    current_values?: Record<string, number>;
    mv_whitelist?: string[];
    constraint_set_sha256?: string;
    target_values: Record<string, number>;
    feature_bounds?: Record<string, [number, number]>;
    fixed_features?: Record<string, number>;
    method?: 'differential_evolution' | 'minimize';
    /** P2-T3：物理约束 */
    physical_constraints?: {
      mass_balance?: { indices: number[]; total: number; tolerance: number } | Array<{ features:string[]; total:number; tolerance:0 }>;
      monotone_pairs?: Array<[number, number]>;
    };
    /** P2-T6：Pareto 方案数量（>= 2 时启用多目标模式，返回 pareto_solutions） */
    num_pareto_solutions?: number;
    /**
     * P1-01：目标工艺码，**必带**。
     * 2026-07-19 补声明——此前类型里没有它，运行期能通全靠 ipc/ml.ts 的
     * `as Parameters<...>[0]` 把类型洗掉；照文档写 TS 字面量反而编译报错，
     * 而删掉它迎合类型又会静默落默认工艺（ml/server.py:117）。两条路都是坑，故补上。
     * 声明为可选是因为 ML 端签名允许缺省，但**业务上不允许**：调用方必须传，
     * 渲染层 page-ml-monitor.js 已一直在传。
     */
    process_code?: string;
  }): Promise<{
    ok: boolean;
    contract?: string; diagnostic_only?: boolean; process_code?: string; served_training_run_id?: string;
    task_id?: number; constraint_set_sha256?: string; in_domain?: boolean; reached?: boolean;
    reference_ranges?: Array<{feature:string; lower:number; upper:number}>;
    /** 单目标模式字段 */
    converged?: boolean;
    refinement_converged?: boolean;
    optimization_loss?: number;
    feature_recommendations?: Array<{
      feature: string;
      recommended_value: number;
      bound_min: number;
      bound_max: number;
      is_fixed: boolean;
      baseline: number;
      deviation_from_baseline: number;
    }>;
    predicted_at_optimum?: Record<string, number>;
    interval_at_optimum?: Record<string, { value: number; q10: number | null; q90: number | null }>;
    target_requested?: Record<string, number>;
    expected_gain_score?: number;
    risk_score?: number;
    execution_complexity?: number;
    /** P2-T6：Pareto 多目标模式字段（num_pareto_solutions >= 2 时） */
    pareto_solutions?: Array<{
      solution_type: 'conservative' | 'balanced' | 'aggressive';
      converged: boolean;
      refinement_converged: boolean;
      optimization_loss: number;
      expected_gain_score: number;
      risk_score: number;
      execution_complexity: number;
      feature_recommendations: Array<{
        feature: string;
        recommended_value: number;
        bound_min: number;
        bound_max: number;
        is_fixed: boolean;
        baseline: number;
        deviation_from_baseline: number;
      }>;
      predicted_at_optimum: Record<string, number>;
      interval_at_optimum: Record<string, { value: number; q10: number | null; q90: number | null }>;
      target_requested: Record<string, number>;
    }>;
    error?: string;
  }> {
    const runId = await this.resolveEndpointVersion(payload.process_code, (payload as { training_run_id?: unknown }).training_run_id, true);
    return this.callVersionedEndpoint('/reverse_infer', payload as unknown as Record<string, unknown>, 120000, runId, payload.process_code);
  }

  /**
   * #24 异步反算：提交任务，立即返回 job_id（真正计算在 ML 服务端后台线程进行）。
   * 配合 reverseInferStatus 轮询、reverseInferCancel 取消，支持进度条 / 可中断 / 离开页面再回来可回看。
   */
  async reverseInferSubmit(payload: Record<string, unknown>): Promise<{
    ok: boolean; job_id?: string; status?: string; error?: string; errorCode?: string;
  }> {
    const pc = typeof payload['process_code'] === 'string' ? payload['process_code'] : undefined;
    const runId = await this.resolveEndpointVersion(pc, payload['training_run_id'], true);
    return this.callVersionedEndpoint('/reverse_infer_submit', payload, 8000, runId, pc);
  }

  /**
   * #24：轮询反算任务状态。status: idle/running/done/failed/cancelled。
   * done 时 result 字段携带与 reverseInfer 同构的结果；failed 时携带 error/errorCode。
   */
  async reverseInferStatus(processCode?: string): Promise<{
    ok: boolean;
    status?: 'idle' | 'running' | 'done' | 'failed' | 'cancelled';
    job_id?: string;
    progress?: number;
    message?: string;
    mode?: string;
    target_values?: Record<string, number>;
    constraints?: Record<string, [number, number]>;
    result?: Record<string, unknown>;
    error?: string;
    errorCode?: string;
  }> {
    const runId = await this.resolveEndpointVersion(processCode);   // 反算任务状态随版本引擎存活：必须问提交时的那一版
    return this.callVersionedEndpoint('/reverse_infer_status', { process_code: processCode }, 8000, runId, processCode);
  }

  /**
   * #24：请求中断当前反算（下一次进度回调时退栈）。
   */
  async reverseInferCancel(processCode?: string): Promise<{ ok: boolean; status?: string }> {
    const runId = await this.resolveEndpointVersion(processCode);
    return this.callVersionedEndpoint('/reverse_infer_cancel', { process_code: processCode }, 8000, runId, processCode);
  }

  /**
   * 单点标准化新颖度检测：当前任务上下文相对训练分布。
   * 真正 PSI 需要基准与当前两个样本窗口，本接口不把单点距离称为 PSI。
   */
  async driftStatus(context: Record<string, unknown>, processCode?: string): Promise<{
    ok: boolean;
    metric?: 'standardized_novelty';
    standardized_novelty_scores?: Record<string, number>;
    novelty_flags?: Record<string, string>;
    overall_novelty?: string;
    high_novelty_features?: string[];
    error?: string;
  }> {
    // 必须按工艺路由：训练参考分布存于各工艺引擎的 training_ref_stats，缺省 process_code 会恒取默认工艺
    // （needle_coke）参考分布，非默认工艺任务的漂移结论将错误（与 trainingVersions/getVersionSnapshot 同理）
    const runId = await this.resolveEndpointVersion(processCode, undefined, true);   // V6.8 H12：生产模式用上岗版本的参考分布
    return this.callVersionedEndpoint('/drift_status', processCode ? { context, process_code: processCode } : { context }, 10000, runId, processCode);
  }

  /**
   * 获取训练版本历史（最近 20 次）
   */
  async trainingVersions(processCode?: string): Promise<{ ok: boolean; versions: Array<{
    version_id: number; trained_at: string; source: string; sample_count: number; target_count: number; avg_r2: number;
    pool_sha256?: string; training_run_id?: string; snapshot_path?: string;
    artifact_paths?: { model_meta?: string; scaler?: string; ood_detector?: string | null; models?: string[] };
  }> }> {
    // 必须按工艺路由：训练版本历史存于 models/<process_code>/version_log.json，缺省 process_code 会恒查默认工艺、看不到其它工艺已训练历史
    return this.callMLService('/training_versions', processCode ? { process_code: processCode } : {}, 5000);
  }

  /**
   * P6-8：获取训练集版本快照（特征列/标签列/样本 ID 列表/pool_sha256）
   */
  async getVersionSnapshot(versionId: number, processCode?: string): Promise<{ ok: boolean; snapshot?: Record<string, unknown>; error?: string }> {
    // 快照文件同样按工艺隔离（models/<process_code>/version_snapshots/），须带 process_code 才能命中
    return this.callMLService('/get_version_snapshot', processCode ? { version_id: versionId, process_code: processCode } : { version_id: versionId }, 5000);
  }

  /**
   * 贝叶斯 DAG 因果推断：由主进程传入特征矩阵，ML 服务运行 PC 算法
   * 返回因果边列表（from/to/strength/direction）和节点列表
   */
  async dagAnalysis(payload: {
    col_names: string[];
    data: number[][];
  }): Promise<{
    ok: boolean;
    nodes?: string[];
    edges?: Array<{ from: string; to: string; strength: number; direction: 'causal' | 'undetermined' }>;
    n_edges_total?: number;
    n_samples?: number;
    algorithm?: string;
    error?: string;
  }> {
    return this.callMLService('/dag_analysis', payload as unknown as Record<string, unknown>, 60000);
  }

  /**
   * DR-8：贝叶斯 BBN 条件概率增量更新（Laplace 平滑计算）。
   * Python 服务只做纯数学计算并返回新值；持久化由调用方（TypeScript）负责。
   *
   * @param parent         - 父节点标签（驳回大类，如 '设备限制'）
   * @param child          - 子节点标签（驳回细项，如 '物理损坏'）
   * @param rejectionType  - 驳回类型字符串（用于记录，不影响计算）
   * @param currentPValue  - 当前条件概率（首次默认 0.5）
   * @param currentCount   - 当前累积样本数（首次默认 0）
   */
  async updateBbn(
    parent: string,
    child: string,
    rejectionType: string,
    currentPValue: number = 0.5,
    currentCount: number = 0,
  ): Promise<{
    ok: boolean;
    parent?: string;
    child?: string;
    new_p_value?: number;
    new_sample_count?: number;
    delta_p?: number;
    rejection_type?: string;
    error?: string;
  }> {
    return this.callMLService('/update_bbn', {
      parent,
      child,
      rejection_type: rejectionType,
      current_p_value: currentPValue,
      current_sample_count: currentCount,
    }, 10000);
  }

  /** No public IPC. The monitor's unversioned cluster centers are not evidence. */
  async clusterInfoForTask(taskId:number,context:Record<string,unknown>,
    expected:{processCode:string;trainingRunId:string;confirm():void}) {
    expected.confirm();
    const pc=this.processCodeForTask(taskId), run=expected.trainingRunId;
    if (!pc || pc!==expected.processCode || !run || !isProductionMode()) return null;
    this.assertProductionModelEligible(pc,'predictEphemeral');
    if(await this.assertLoadedModelIsActive(pc)!==run) return null;
    expected.confirm();
    if(!isProductionMode() || this.processCodeForTask(taskId)!==pc) return null;
    const prediction_context={...predictionContextForTask(getDatabase(),taskId,context,pc),task_id:taskId,process_code:pc};
    const result=await this.callVersionedEndpoint<Record<string,unknown>>('/cluster_info',
      {task_id:taskId,process_code:pc,prediction_context},5000,run,pc);
    expected.confirm();
    const count=result.n_clusters, id=result.cluster_id;
    if (!isProductionMode()||result.ok!==true||result.task_id!==taskId||result.process_code!==pc||result.served_training_run_id!==run||
        typeof count!=='number'||!Number.isSafeInteger(count)||typeof id!=='number'||!Number.isSafeInteger(id)||id<0||id>=count) return null;
    return {id,count};
  }

  /**
   * ADV-4：获取 K-Means 工况分群信息（簇数量、样本分布、簇中心向量）
   */
  async clusterInfo(processCode?: string): Promise<{
    ok: boolean;
    n_clusters: number;
    cluster_sample_counts: number[];
    cluster_centers: number[][] | null;
    has_cluster_models: boolean;
    min_samples_required: number;
    current_sample_count: number;
    error?: string;
  }> {
    // 必须按工艺路由：K-Means 簇是各工艺引擎独立训练的状态，缺省 process_code 会恒取默认工艺分群
    return this.callMLService('/cluster_info', processCode ? { process_code: processCode } : {}, 5000);
  }

  /**
   * 清空数据池并删除所有模型
   */
  async clearMLData(processCode?: string): Promise<{ ok: boolean; message?: string; error?: string }> {
    // #18/#25 P4b：仅清指定工艺池（缺省 → Python 端默认 needle_coke）
    return this.callMLService('/clear_data', processCode ? { process_code: processCode } : {});
  }

  /**
   * 查询训练状态（轮询用）
   */
  async getTrainStatus(processCode?: string): Promise<MLTrainStatus> {
    // #18/#25 P4b：按工艺查训练状态（缺省 → Python 端默认 needle_coke）
    // P0-C：单次状态查询必须立即返回 alive/warming，绝不把 Dashboard/IPC 阻塞数分钟。
    return this.callMLService<MLTrainStatus>(
      '/train_status',
      processCode ? { process_code: processCode } : {},
      ML_STATUS_REQUEST_TIMEOUT_MS,
    );
  }

  /**
   * V6.7 J28：**等这次训练真正结束，并把真实结果带回来。**
   *
   * `/train` 是异步的：它写完数据池就返回 `{ok:true, added, total}`，训练在侧车的
   * 后台线程里跑。主进程原先直接拿这个 ok 去 `finishTrainingRun`，于是首客真机上出现了
   * 教科书式的"提示成功但没生效"——界面「已确认」、审计 TRAINING_RUN_FINISHED
   * status=validated、窗状态 confirmed，而 ml.log 里写着
   * `ValueError: 有效样本不足（当前 1 条，至少需要 5 条）`，`ml/models/fcc/` 下一个模型文件都没有。
   * 三侧证据全在说训练成功，唯独模型不存在。
   *
   * 这里按 `/train_status` 轮询到状态脱离 training 为止，返回**这次训练到底成没成**。
   * 超预算不猜：返回 `timedOut`，由调用方如实记成"未确认完成"，绝不记成成功。
   */
  /**
   * V6.7 J36：取回**本次训练**的版本条目（含训练产物清单）。
   *
   * 模型注册要求收据能指向具体工件（snapshot_path / model_meta / scaler / models 全绝对路径）
   * 且版本收据的 training_run_id 与收据一致。这些路径**只有侧车知道**，此前从没回传过，
   * 于是主进程永远拼不出注册要的证据 —— M6 在所有入口都不可达。
   *
   * 按 `training_run_id` 匹配而不是取最后一条：并发/重试时"最后一条"可能是别人的训练，
   * 那样注册证据会指向另一次训练的工件，比拿不到更糟。
   */
  async trainingVersionFor(trainingRunId: string, processCode?: string): Promise<ArchivedTrainingReceipt | null> {
    if (typeof trainingRunId !== 'string' || !trainingRunId || trainingRunId.trim() !== trainingRunId ||
        typeof processCode !== 'string' || !processCode || processCode.trim() !== processCode) return null;
    try {
      const res = await this.callMLService<{ ok?: boolean; versions?: unknown[] }>('/training_versions', {
        process_code: processCode, training_run_id: trainingRunId,
      });
      // Legacy sidecars return a list without frozen per-target evidence. Never use it as a receipt.
      if (res?.ok !== true || !Array.isArray(res.versions) || res.versions.length !== 1) return null;
      const row = res.versions[0];
      return isArchivedTrainingReceipt(row, processCode, trainingRunId) ? row : null;
    } catch {
      return null;
    }
  }
  async awaitTrainingOutcome(processCode?: string, budgetMs = 180_000): Promise<{
    trained: boolean;
    timedOut: boolean;
    status: string;
    message: string;
    metrics: Record<string, unknown>;
    modelLoaded: boolean;
    sampleCount: number;
  }> {
    const startedAt = Date.now();
    let last: MLTrainStatus | null = null;
    let delayMs = 500;
    // 侧车从未可达时的早退阈值：给足几次重试（含一次退避），但不拿整整 3 分钟去等一个不存在的进程。
    const UNREACHABLE_GIVEUP_MS = 8_000;
    let everReachable = false;
    let consecutiveUnreachable = 0;
    let lastError = '';
    while (Date.now() - startedAt < budgetMs) {
      try {
        last = await this.getTrainStatus(processCode);
        everReachable = true;
        consecutiveUnreachable = 0;
        const failed = last?.status === 'failed' || last?.training_code === 'TRAINING_FAILED';
        if (failed || last?.status !== 'training') {
          // A loaded model by itself is not a successful status. This is a
          // transport check only; version ownership is checked separately.
          const ack = last as (MLTrainStatus & { ok?: unknown }) | null;
          const sampleCount = Number.isSafeInteger(ack?.sample_count) && ack && ack.sample_count > 0
            ? ack.sample_count : 0;
          const loaded = ack?.model_loaded === true;
          const metrics = ack?.metrics && typeof ack.metrics === 'object' && !Array.isArray(ack.metrics)
            ? ack.metrics : null;
          const complete = (ack?.status === 'idle' || ack?.status === 'done') &&
            ack.training_code === 'TRAINING_IDLE' && ack.service_state === 'ready' &&
            ack.ml_available === true && (ack.ok === undefined || ack.ok === true) &&
            loaded && sampleCount > 0 && metrics !== null;
          if (!failed && !complete) {
            return { trained:false, timedOut:false, status:'unconfirmed', metrics:{}, modelLoaded:loaded, sampleCount,
              message:'训练状态缺少完整、一致的完成回执，请核对本次训练记录。' };
          }
          return {
            trained: complete,
            timedOut: false,
            status: failed ? 'failed' : last.status,
            message: String(last.message || ''),
            metrics: metrics ?? {},
            modelLoaded: loaded,
            sampleCount,
          };
        }
      } catch (error) {
        // 状态查询本身失败不等于训练失败，但也不能当成功。
        // **区分两种失败**：
        //   · 中途掉线（此前探到过状态）⇒ 侧车确实在，可能正忙/重启，继续等满预算；
        //   · 从第一次探测起就连不上 ⇒ 侧车根本没起来，再等 3 分钟也等不出结果，
        //     只会让操作员对着"确认中"干等，最后收到一句"状态未知"。如实早退。
        last = last ?? null;
        consecutiveUnreachable += 1;
        lastError = error instanceof Error ? error.message : String(error);
        if (!everReachable && Date.now() - startedAt >= UNREACHABLE_GIVEUP_MS) {
          return {
            trained: false,
            timedOut: true,
            status: 'unreachable',
            message: `ML 服务始终不可达（连续 ${consecutiveUnreachable} 次状态查询失败：${lastError}）；`
              + '样本已入池，训练结果无法确认，请先确认 ML 服务已启动再重训',
            metrics: {},
            modelLoaded: false,
            sampleCount: 0,
          };
        }
      }
      await new Promise(resolve => setTimeout(resolve, delayMs));
      delayMs = Math.min(delayMs * 1.5, 3000);
    }
    return {
      trained: false,
      timedOut: true,
      status: last ? String(last.status || '') : 'unknown',
      message: last ? String(last.message || '') : '训练状态未知（状态查询始终未返回）',
      metrics: (last?.metrics || {}) as Record<string, unknown>,
      modelLoaded: last?.model_loaded === true,
      sampleCount: last && Number.isSafeInteger(last.sample_count) && last.sample_count > 0 ? last.sample_count : 0,
    };
  }

  /**
   * 发布门/显式启动流程专用：在独立冷启动总预算内等待状态脱离 alive/warming。
   * 常规状态展示只调用 getTrainStatus()，因此仍能即时显示“初始化中”。
   */
  async waitForTrainStatusReady(processCode?: string): Promise<MLTrainStatus> {
    const payload = processCode ? { process_code: processCode } : {};
    const startedAt = Date.now();
    let delayMs = 200;
    let lastError: unknown = null;
    while (Date.now() - startedAt < ML_COLD_START_BUDGET_MS) {
      const remainingMs = ML_COLD_START_BUDGET_MS - (Date.now() - startedAt);
      try {
        const status = await this.callMLService<MLTrainStatus>(
          '/train_status',
          payload,
          Math.max(250, Math.min(ML_STATUS_REQUEST_TIMEOUT_MS, remainingMs)),
        );
        if (status.service_state !== 'alive' && status.service_state !== 'warming') {
          return status;
        }
        lastError = new Error(`[${status.readiness_code}] ${status.readiness_message}`);
      } catch (error) {
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        if (!/timeout|ECONNRESET|ECONNREFUSED|ERR_EMPTY_RESPONSE|socket hang up/i.test(message)) {
          throw error;
        }
      }
      const sleepMs = Math.min(delayMs, Math.max(0, ML_COLD_START_BUDGET_MS - (Date.now() - startedAt)));
      if (sleepMs > 0) await new Promise(resolve => setTimeout(resolve, sleepMs));
      delayMs = Math.min(delayMs * 2, 2000);
    }
    const detail = lastError instanceof Error ? lastError.message : String(lastError || 'unknown');
    throw new Error(`[ML_COLD_START_TIMEOUT] ML 服务预热超过 ${ML_COLD_START_BUDGET_MS}ms：${detail}`);
  }

  /** K4：训练期固化的模型卡评估证据（无样本 ID / 无原始特征）。 */
  async getModelCardEvidence(processCode?: string): Promise<Record<string, unknown>> {
    // V6.8 H12：生产模式读上岗版本训练时固化的证据，而不是「最近一次训练」的（可能是候选）
    const runId = await this.resolveEndpointVersion(processCode, undefined, true);
    return this.callVersionedEndpoint('/model_card_evidence', processCode ? { process_code: processCode } : {}, 5000, runId, processCode);
  }

  /**
   * Phase 8 Stage 3 · 8.9 RAG 端点通用调用（支持 GET/POST）。
   * path 示例：'embed' → '/rag/embed'，'retrieve' → '/rag/retrieve'，'status' → '/rag/status'（GET）
   */
  callRag<T = unknown>(
    endpoint: string,
    payload: Record<string, unknown> | null,
    method: 'POST' | 'GET' = 'POST',
    timeoutMs = 30_000,
  ): Promise<T> {
    const fullPath = `/rag/${endpoint}`;
    if (method === 'GET') {
      return new Promise((resolve, reject) => {
        const request = net.request({ method: 'GET', url: this.serviceUrl + fullPath });
        if (this.authToken) request.setHeader('X-ML-Token', this.authToken);
        const timer = setTimeout(() => { request.abort(); reject(new Error(`RAG GET timeout (${timeoutMs}ms)`)); }, timeoutMs);
        request.on('response', (response) => {
          clearTimeout(timer);
          let data = '';
          response.on('data', (chunk) => { data += chunk.toString(); });
          response.on('end', () => {
            try { resolve(JSON.parse(data) as T); }
            catch { reject(new Error(`RAG GET parse error: ${data}`)); }
          });
        });
        request.on('error', (err) => { clearTimeout(timer); reject(err); });
        request.end();
      });
    }
    return this.callMLService<T>(fullPath, payload ?? {}, timeoutMs);
  }

  /**
   * Batch 2（P1）：探索轨物理隔离端点调用（仅访问 /exploratory/* → models_exploratory/<pc>/）。
   */
  callExploratory<T = Record<string, unknown>>(
    endpoint: 'status' | 'train' | 'shap' | 'whatif' | 'similar',
    payload: Record<string, unknown>,
    timeoutMs = 8_000,
  ): Promise<T> {
    return this.callMLService<T>(`/exploratory/${endpoint}`, payload ?? {}, timeoutMs);
  }

  private callMLService<T>(path: string, payload: Record<string, unknown>, customTimeout?: number): Promise<T> {
    const timeout_ms = customTimeout || ML_SERVICE_TIMEOUT;
    const body = JSON.stringify(payload);
    const maxAttempts = 3;

    const attempt = (attemptNo: number): Promise<T> => new Promise((resolve, reject) => {
      const request = net.request({
        method: 'POST',
        url: this.serviceUrl + path,
      });

      request.setHeader('Content-Type', 'application/json');
      if (this.authToken) {
        request.setHeader('X-ML-Token', this.authToken);
      }
      const timeout = setTimeout(() => {
        request.abort();
        reject(new Error(`ML Service timeout after ${timeout_ms}ms`));
      }, timeout_ms);

      request.on('response', (response) => {
        clearTimeout(timeout);
        let data = '';
        response.on('data', (chunk) => { data += chunk.toString(); });
        response.on('end', () => {
          try {
            if (response.statusCode !== 200) {
              reject(new Error(`ML Service error ${response.statusCode}: ${data}`));
            } else {
              resolve(JSON.parse(data) as T);
            }
          } catch (e) {
            reject(new Error(`ML Service response parse error: ${data}`));
          }
        });
      });

      request.on('error', (err) => {
        clearTimeout(timeout);
        if (attemptNo < maxAttempts && /ERR_EMPTY_RESPONSE|ECONNRESET|ECONNREFUSED|socket hang up/i.test(err.message)) {
          setTimeout(() => {
            attempt(attemptNo + 1).then(resolve).catch(reject);
          }, attemptNo * 250);
          return;
        }
        reject(new Error(`ML Service connection error: ${err.message}`));
      });

      request.write(body);
      request.end();
    });

    return attempt(1);
  }
}

export const mlBridgeService = new MLBridgeService();
