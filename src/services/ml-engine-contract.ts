/**
 * V6.8 S3-2（R22 / R28）· S3-c：数据引擎的数字契约——影子期、自动退回与样本来源的取值，只在这里定义一份。
 *
 * 编排器、影子预测（ml-bridge-service.predictShadow）、门与反例都从这里取，不各写各的数字
 * （「同一个判据写两遍迟早分家」）。数值全部来自负责人裁定，不是工程默认：
 *   · R28-Q3：影子期每目标至少 10 条已回填实绩的观测，且跨至少 2 个批次；
 *   · R28-Q4：自动退回 = 最近 10 条观测的区间覆盖率低于**冻结门槛**（门槛取该模型冻结的 min_interval_coverage）；
 *   · R22 / D2：只收本厂真实来源的样本（导入 / 真实生产），合成、测试、随包、来源不明、混合一律不收。
 */

/** R28-Q3：影子期每个目标至少要有多少条已回填实绩的影子观测。 */
export const SHADOW_MIN_OBSERVATIONS_PER_TARGET = 10;
/** R28-Q3：这些观测至少要跨多少个互异批次。 */
export const SHADOW_MIN_DISTINCT_BATCHES = 2;
/** R28-Q4：自动退回看最近多少条观测。 */
export const RETIRE_RECENT_OBSERVATIONS = 10;

/**
 * 引擎训练样本允许的数据来源（与 ml-readiness-service 的「生产配对样本」口径同值）。
 * 刻意写成白名单而不是「排除 NON_EVIDENCE 三类」：随包 / 来源不明（LEGACY_EXISTING）/ 混合（MIXED）
 * 同样不是本厂独立产生的实测事实，黑名单会漏掉它们。
 */
export const ENGINE_ADMITTED_DATA_ORIGINS: readonly string[] = Object.freeze(['IMPORTED', 'REAL_PRODUCTION']);

export function isEngineAdmittedOrigin(origin: unknown): boolean {
  return typeof origin === 'string' && ENGINE_ADMITTED_DATA_ORIGINS.includes(origin);
}

/** 影子预测被拒的原因码（predictShadow 抛出，编排器据此落人话）。 */
export type ShadowRefusalCode =
  | 'SHADOW_MODEL_NOT_FOUND'
  | 'SHADOW_MODEL_STATUS_NOT_ALLOWED'
  | 'SHADOW_MODEL_NOT_ENGINE_TRAINED'
  | 'SHADOW_MODEL_NOT_PRODUCTION_SOURCE'
  | 'SHADOW_MODEL_NOT_LOADED'
  | 'SHADOW_TASK_NOT_OBSERVABLE';

export class ShadowPredictionRefusedError extends Error {
  readonly errorCode: ShadowRefusalCode;
  constructor(errorCode: ShadowRefusalCode, message: string) {
    super(message);
    this.name = 'ShadowPredictionRefusedError';
    this.errorCode = errorCode;
  }
}
