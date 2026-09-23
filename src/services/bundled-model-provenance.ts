/**
 * V6.7 J81：**随包出厂模型的血缘与对外披露口径**。
 *
 * ## 缺陷本体（阶段 11 装机态实测）
 * 清数据卸载 → 装带语料的包 → 首启选 PRODUCTION ⇒ 库里 `process_defs=0`、`ml_model_registry=0`，
 * 客户刚开完户、一次训练都没跑过。而 `seedBundledMlModels()` 仍会把随包
 * `needle_coke` / `alkylation` 模型拷进 `userData/ml/models`（它和语料植入是两条独立动作）。
 * 侧车看到目录里有模型就把它加载了，`ml:trainStatus` 于是返回
 * `model_loaded:true` / `status:'done'` / `readiness_code:'ML_READY'` / `sample_count:9523` + 完整指标，
 * 模型监控页照单渲染成「模型状态=已完成 / 数据池样本=9523 条 / 已训练目标=4 个 / R² 优秀」。
 *
 * **同一时刻治理侧 `mlReadiness:get` 是诚实的**（`runnable:false`、给了阻断码与下一步）——
 * 误导来自**侧车工件状态被当成产品可用性**，绕开了注册/晋级/激活链。
 *
 * ## 负责人裁定（2026-09-20）：**② 不算可用**
 * 「`trainStatus` 在无注册行时不得报 `ML_READY`/`model_loaded`，界面按"尚未训练"渲染，
 *   出厂模型只在工艺装好并走完注册链后才出现。」
 *
 * ## 判据为什么是这三条的合取
 * 1. **出厂标记**（`.bundled-model-origin.json`，由 `seedBundledMlModels()` 落）——
 *    **正向证据**说明"这个目录是包带来的"，而不是靠"库里没记录"反推
 *    （反推会把首启被打断、或任何缺记录的状态一起判成出厂模型，那是间接信号）。
 * 2. **本机训练记录为 0**：`model_training_runs` 里该工艺一条都没有 ⇒ 这台机器确实没训练过。
 *    有记录就照常报——**本机训练出来的模型不在本裁定范围内**，否则会打瘫正常主流程。
 * 3. **没有走完注册链**：`ml_model_registry` 里该工艺没有 `approved`/`active` 行。
 *    有了就照常报——这正是裁定里"工艺装好并走完注册链后才出现"的那一半。
 *
 * 三条同时成立才压制。任一不成立都按原样透传：**本模块只会让声明变弱，不会让它变强**。
 *
 * 本文件**不导入 electron**：目录与数据库句柄都由调用方显式传入，
 * 门可以直接 require 它并用临时目录 + 临时库把每个分支逼出来。
 */
import fs from 'fs';
import path from 'path';

/** 出厂标记文件名。放在 `userData/ml/models/<process_code>/` 下。 */
export const BUNDLED_MODEL_ORIGIN_FILE = '.bundled-model-origin.json';

/** 侧车在 `process_code` 缺省时路由到的默认工艺（`ml/server.py:118`）。 */
export const ML_DEFAULT_PROCESS_CODE = 'needle_coke';

export interface BundledModelOrigin {
  /** 植入时的应用版本。 */
  appVersion: string;
  /** 植入时刻（ISO）。 */
  seededAt: string;
  /** 来源：随包资源目录。留字段是为了将来出现别的来源时能分辨。 */
  source: 'packaged_resources';
  /** 随包模型的训练数据为合成演示数据；此来源只允许演示，不能用于真实客户预测。 */
  data_origin: 'SYNTHETIC_DEMO';
  customer_prediction_allowed: false;
}

export interface FactoryModelVerdict {
  process_code: string;
  /** 该工艺的模型目录带出厂标记。 */
  bundled: boolean;
  /** 包内原始训练数据来源，明确告诉操作者它是合成演示数据。 */
  bundled_data_origin: 'SYNTHETIC_DEMO' | null;
  /** V6.8 D2：原始随包模型永不具备真实客户预测资格。 */
  bundled_model_customer_prediction_allowed: false;
  /** 本机训练记录条数（`model_training_runs`）。 */
  local_training_runs: number;
  /** 已走完注册链的行数（`ml_model_registry` 的 approved/active）。 */
  admitted_registry_rows: number;
  /** 是否必须按"尚未训练"对外呈现。 */
  suppress: boolean;
  /** 人话原因。suppress 为 false 时为空串。 */
  reason: string;
  /** 人话下一步。suppress 为 false 时为空串。 */
  next_step: string;
}

/** 最小数据库形状：只要能 prepare/get 即可，方便门用 better-sqlite3 临时库驱动。 */
export interface ProvenanceDb {
  prepare(sql: string): { get(...params: unknown[]): unknown };
}

export function writeBundledModelOrigin(processDir: string, origin: BundledModelOrigin): void {
  fs.writeFileSync(path.join(processDir, BUNDLED_MODEL_ORIGIN_FILE), JSON.stringify(origin, null, 2), 'utf-8');
}

export function readBundledModelOrigin(processDir: string): BundledModelOrigin | null {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(path.join(processDir, BUNDLED_MODEL_ORIGIN_FILE), 'utf-8')
    ) as Partial<BundledModelOrigin>;
    if (parsed.source !== 'packaged_resources') return null;
    return {
      appVersion: String(parsed.appVersion ?? ''),
      seededAt: String(parsed.seededAt ?? ''),
      source: 'packaged_resources',
      // 兼容 V6.7 已写入的旧标记：所有当时的 packaged_resources 模型均来自合成训练池。
      data_origin: 'SYNTHETIC_DEMO',
      customer_prediction_allowed: false,
    };
  } catch {
    return null;   // 缺失或损坏一律按"没有出厂标记"处理：不压制，保持原样透传
  }
}

function countOrZero(db: ProvenanceDb, sql: string, ...params: unknown[]): number {
  try {
    const row = db.prepare(sql).get(...params) as { n?: number } | undefined;
    return Number(row?.n ?? 0);
  } catch {
    // 表不存在（老库 / 门的临时库）按 0 处理：0 只会让判据**更**倾向压制，
    // 而压制是"少声明"，不会造成虚假可用。
    return 0;
  }
}

export function assessFactoryModel(
  processCode: string | undefined,
  db: ProvenanceDb,
  modelsDir: string,
): FactoryModelVerdict {
  const code = (processCode || '').trim() || ML_DEFAULT_PROCESS_CODE;
  const origin = readBundledModelOrigin(path.join(modelsDir, code));
  const localRuns = countOrZero(
    db, 'SELECT COUNT(*) AS n FROM model_training_runs WHERE process_code = ?', code,
  );
  const admitted = countOrZero(
    db,
    "SELECT COUNT(*) AS n FROM ml_model_registry WHERE process_code = ? AND status IN ('approved','active')",
    code,
  );
  const suppress = !!origin && localRuns === 0 && admitted === 0;
  return {
    process_code: code,
    bundled: !!origin,
    bundled_data_origin: origin ? origin.data_origin : null,
    bundled_model_customer_prediction_allowed: false,
    local_training_runs: localRuns,
    admitted_registry_rows: admitted,
    suppress,
    reason: suppress
      ? '这台机器上还没有训练过该工艺的模型。当前目录里的是随软件包附带的出厂模型（训练数据来源：合成演示数据），'
        + '尚未按本机数据验证、也未走完模型注册与启用流程，因此不作为可用模型展示。'
      : '',
    next_step: suppress
      ? '请先完成该工艺的数据接入与训练；训练完成并通过模型注册、启用后，这里才会显示模型状态与指标。'
      : '',
  };
}

/**
 * `ml:trainStatus` 的对外形状里需要被压制的字段。
 * 刻意写成宽松可选：这里不复述 `MLTrainStatus` 的全部字段（那会变成第二份契约、必然漂移），
 * 只声明本模块真正会覆写的那几个。
 */
export interface TrainStatusLike {
  status?: unknown;
  message?: unknown;
  sample_count?: unknown;
  model_loaded?: unknown;
  targets?: unknown;
  feature_count?: unknown;
  metrics?: unknown;
  readiness_code?: unknown;
  readiness_message?: unknown;
}

/** 压制后使用的就绪码。**不复用 ML_READY 之外的既有码**，以便现场一眼分辨是这条裁定拦的。 */
export const FACTORY_MODEL_NOT_ADMITTED = 'FACTORY_MODEL_NOT_ADMITTED';

/**
 * 把血缘裁决**叠加**到侧车返回的训练状态上。
 *
 * ⚠ 只在 IPC 边界叠加，**不改 `mlBridgeService.getTrainStatus()` 本身**：
 * 训练完成判定（`awaitTrainingOutcome`）直接调服务层，它要的是侧车的原始事实；
 * 在服务层压制会让"刚训练完的模型"在写库之前被自己判成出厂模型。
 * 一处边界、一个方向（只会让声明变弱），两条链互不干扰。
 */
export function applyFactoryModelDisclosure<T extends TrainStatusLike>(
  status: T,
  verdict: FactoryModelVerdict,
): T & { factory_model: FactoryModelVerdict } {
  if (!verdict.suppress) return { ...status, factory_model: verdict };
  return {
    ...status,
    status: 'idle',
    model_loaded: false,
    sample_count: 0,
    targets: [],
    feature_count: 0,
    metrics: {},
    message: verdict.reason,
    readiness_code: FACTORY_MODEL_NOT_ADMITTED,
    readiness_message: verdict.next_step,
    factory_model: verdict,
  };
}
