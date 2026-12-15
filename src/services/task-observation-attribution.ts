/**
 * W5-2/04：只读归属契约。输入必须由服务层根据当前调用人已获准读取的执行、
 * 已核原值及冻结的预测上下文组装；不接受 IPC 传入对象，不签发权限或资格。
 * 仅覆盖已确认生产批次且有样品身份的一条窄路径。存量行缺身份时保留待核，
 * 不从“最近”或相同字段名推断。未接写库，不可据此改旧预测或认定效果。
 */
import { z } from 'zod';

const ref = z.string().min(1).max(256).refine(s => s.trim() === s);
const positive = z.number().int().positive().safe();
const time = z.string().length(24).refine(s => Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s)
  .transform(s => Date.parse(s)); // 边界只收已完成时区归一的 UTC 毫秒时间。
const identity = z.object({
  taskId: positive, processCode: ref, productionBatchId: ref, sampleId: ref, executionId: positive,
});
const outcome = identity.extend({ targetField: ref, unit: ref });
const execution = outcome.extend({
  confirmed: z.literal(true), actionField: ref, executedAt: time, windowStart: time, windowEnd: time,
  forecastRef: z.object({ id: ref, modelId: positive, trainingRunId: ref }).strict().nullable(),
}).strict();
const measurement = outcome.extend({
  lineageId: ref, sourceRecordId: ref, verified: z.literal(true), value: z.number().finite(),
  sampledAt: time, availableAt: time, registeredAt: time,
}).strict();
const forecast = outcome.extend({
  id: ref, modelId: positive, trainingRunId: ref, purpose: z.literal('ANALYSIS'),
  value: z.number().finite(), issuedAt: time, windowStart: time, windowEnd: time,
}).strict();

type Outcome = z.infer<typeof outcome>;
function sameOutcome(a: Outcome, b: Outcome): boolean {
  return a.taskId === b.taskId && a.processCode === b.processCode &&
    a.productionBatchId === b.productionBatchId && a.executionId === b.executionId &&
    a.sampleId === b.sampleId && a.targetField === b.targetField && a.unit === b.unit;
}

type Check =
  | { state: 'PENDING'; reason: 'EXECUTION' | 'SOURCE' | 'IDENTITY' | 'TIME' }
  | { state: 'MEASUREMENT_ONLY'; lineageId: string; reason: 'NO_PREDICTION' | 'FORECAST_AMBIGUOUS' | 'FORECAST_MISMATCH' | 'LATE_PREDICTION' }
  | { state: 'MATCHED'; lineageId: string; forecastId: string };

/** 一次检查一条已定位实测；预测记录由原执行快照具名选择，而不是从化验端回填选择。
 * 不接收空缺测值为 0。无法定位预测不妨碍保留合法实测，但绝不计算误差。
 */
export function assessTaskObservation(
  frozen: z.input<typeof execution>, fact: z.input<typeof measurement>,
  candidates: readonly z.input<typeof forecast>[],
): Check {
  const x = execution.safeParse(frozen);
  if (!x.success || x.data.actionField === x.data.targetField || x.data.executedAt > x.data.windowStart || x.data.windowStart > x.data.windowEnd) {
    return { state: 'PENDING', reason: 'EXECUTION' };
  }
  const m = measurement.safeParse(fact);
  if (!m.success) return { state: 'PENDING', reason: 'SOURCE' };
  const expected = x.data, observed = m.data;
  if (!sameOutcome(expected, observed)) return { state: 'PENDING', reason: 'IDENTITY' };
  if (observed.sampledAt < expected.windowStart || observed.sampledAt > expected.windowEnd ||
      observed.sampledAt > observed.availableAt || observed.availableAt > observed.registeredAt) {
    return { state: 'PENDING', reason: 'TIME' };
  }
  const lineageId = observed.lineageId;
  const link = expected.forecastRef;
  if (link == null) {
    return { state: 'MEASUREMENT_ONLY', lineageId, reason: 'NO_PREDICTION' };
  }
  // Do not filter out unreadable identities (including sparse slots): any one
  // could be a second instance of the named forecast. Other clear IDs need
  // no payload inspection. No prediction is still a valid observation.
  let exact: z.input<typeof forecast> | undefined;
  if (Array.isArray(candidates)) {
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) ||
          !Object.prototype.hasOwnProperty.call(candidate, 'id') || !ref.safeParse(candidate.id).success) {
        return { state: 'MEASUREMENT_ONLY', lineageId, reason: 'FORECAST_AMBIGUOUS' };
      }
      if (candidate.id !== link.id) continue;
      if (exact) return { state: 'MEASUREMENT_ONLY', lineageId, reason: 'FORECAST_AMBIGUOUS' };
      exact = candidate;
    }
  }
  if (!exact) {
    return { state: 'MEASUREMENT_ONLY', lineageId, reason: 'FORECAST_AMBIGUOUS' };
  }
  const prediction = forecast.safeParse(exact);
  if (!prediction.success || !sameOutcome(expected, prediction.data) ||
      prediction.data.modelId !== link.modelId || prediction.data.trainingRunId !== link.trainingRunId ||
      observed.sampledAt < prediction.data.windowStart || observed.sampledAt > prediction.data.windowEnd) {
    return { state: 'MEASUREMENT_ONLY', lineageId, reason: 'FORECAST_MISMATCH' };
  }
  // 执行时冻结的具名快照不能引用之后才签出的预测。结果晚到不延长
  // 该时限；若采样与执行恰好同刻，仍须严格早于采样，不能事后配对。
  if (prediction.data.issuedAt > expected.executedAt || prediction.data.issuedAt >= observed.sampledAt) {
    return { state: 'MEASUREMENT_ONLY', lineageId, reason: 'LATE_PREDICTION' };
  }
  return { state: 'MATCHED', lineageId, forecastId: prediction.data.id };
}
